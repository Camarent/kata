"""Graph store spike (D2): checks the kg_ draft schema on the dev Postgres before phase 2 writes it.

Run from the repository root with the dev server up (scripts/dev/pg.sh start):

    eval "$(scripts/dev/pg.sh env)" && .venv/bin/python scripts/spike/graph_store_spike.py --out docs/research/graph-store-spike.md

The script creates scratch databases named kg_spike_*, seeds them with synthetic data, runs the
checks, writes the result table and the draft SQL to --out, and drops every scratch database in a
finally block. It exits 1 when any check is not PASS.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

# The venv does not install kata_core; scripts/db/kata_db.py needs PYTHONPATH=core for the same reason.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "core"))
from kata_core.config import Config, load_config
from kata_core.storage.provision import (
    connect,
    create_database,
    drop_database,
)

CONCEPT_COUNT = 5_000
TOPIC_COUNT = 300
POINT_COUNT = 50_000
PROGRESS_COUNT = 100_000
SOURCE_COUNT = 200
ROOT_TOPIC_ID = 1
ROOT_CONCEPT_ID = 1
MERGE_LOSER_ID = 4_000
MERGE_WINNER_ID = 4_001
CLOSURE_STARTS = 50
SUBTREE_LIMIT_MS = 200.0
PREREQ_LIMIT_MS = 200.0
ROLLUP_LIMIT_MS = 1_000.0
WEB_VM_MEMORY_BYTES = 3_400_000_000
MS_PER_SECOND = 1_000.0
DOCKER_TOOL = "docker"
LOCAL_PG_CONTAINER_PREFIX = "kata-pg-"
# Every scratch database name starts with this; run_checks, main and the leftover query all use it.
SCRATCH_PREFIX = "kg_spike"
BYTES_PER_KIB = 1024
BYTES_PER_MB = 1e6
BYTES_PER_GB = 1e9

# The final draft schema (D4). Phase 2 copies this text into core/migrations/0033_kata_graph.sql.
DRAFT_SQL = """CREATE TABLE kg_sources (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  page_key text NOT NULL,
  url text NOT NULL,
  title text NOT NULL DEFAULT '',
  trust text NOT NULL DEFAULT 'normal' CHECK (trust IN ('low', 'normal', 'high')),
  UNIQUE (user_id, page_key)
);

CREATE TABLE kg_topics (
  id bigserial PRIMARY KEY,
  parent_id bigint REFERENCES kg_topics (id),
  name text NOT NULL,
  norm_name text NOT NULL,
  merged_into bigint REFERENCES kg_topics (id),
  CHECK (merged_into IS NULL OR merged_into <> id),
  UNIQUE NULLS NOT DISTINCT (parent_id, norm_name)
);

CREATE TABLE kg_concepts (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  norm_name text NOT NULL,
  merged_into bigint REFERENCES kg_concepts (id),
  trust text NOT NULL DEFAULT 'provisional' CHECK (trust IN ('provisional', 'solid')),
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  CHECK (merged_into IS NULL OR merged_into <> id)
);
CREATE INDEX kg_concepts_norm_idx ON kg_concepts (norm_name);

CREATE TABLE kg_concept_topics (
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  topic_id bigint NOT NULL REFERENCES kg_topics (id),
  PRIMARY KEY (concept_id, topic_id)
);
CREATE INDEX kg_concept_topics_topic_idx ON kg_concept_topics (topic_id);

CREATE TABLE kg_aliases (
  id bigserial PRIMARY KEY,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  alias text NOT NULL,
  norm_alias text NOT NULL,
  UNIQUE (concept_id, norm_alias)
);

CREATE TABLE kg_points (
  id bigserial PRIMARY KEY,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  question text NOT NULL,
  answer text NOT NULL,
  quote text NOT NULL DEFAULT '',
  priority text NOT NULL CHECK (priority IN ('core', 'detail')),
  qtype text NOT NULL CHECK (qtype IN ('recall', 'why', 'apply', 'compare')),
  claim_source text,
  owner_user_id bigint,
  identity_key text NOT NULL,
  trust text NOT NULL DEFAULT 'provisional' CHECK (trust IN ('provisional', 'solid')),
  merged_into bigint REFERENCES kg_points (id),
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  CHECK (merged_into IS NULL OR merged_into <> id)
);
CREATE INDEX kg_points_concept_idx ON kg_points (concept_id);

CREATE TABLE kg_point_sources (
  point_id bigint NOT NULL REFERENCES kg_points (id),
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  quote text NOT NULL DEFAULT '',
  PRIMARY KEY (point_id, source_id)
);

CREATE TABLE kg_contexts (
  id bigserial PRIMARY KEY,
  concept_id bigint REFERENCES kg_concepts (id),
  topic_id bigint REFERENCES kg_topics (id),
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  text text NOT NULL,
  owner_user_id bigint,
  CHECK ((concept_id IS NULL) <> (topic_id IS NULL))
);

CREATE TABLE kg_mentions (
  id bigserial PRIMARY KEY,
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  name text NOT NULL,
  norm_name text NOT NULL,
  concept_id bigint REFERENCES kg_concepts (id)
);

CREATE TABLE kg_edges (
  id bigserial PRIMARY KEY,
  from_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  to_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  kind text NOT NULL CHECK (kind IN ('part_of', 'requires', 'example_of', 'related')),
  source_id bigint REFERENCES kg_sources (id),
  UNIQUE (from_concept_id, to_concept_id, kind),
  CHECK (from_concept_id <> to_concept_id)
);
CREATE INDEX kg_edges_requires_idx ON kg_edges (from_concept_id) WHERE kind = 'requires';

CREATE TABLE kg_merges (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('concept', 'point', 'topic')),
  canonical_id bigint NOT NULL,
  merged_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  CHECK (canonical_id <> merged_id)
);
CREATE UNIQUE INDEX kg_merges_active_idx ON kg_merges (entity, merged_id) WHERE undone_at IS NULL;

CREATE TABLE kg_versions (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('concept', 'point', 'topic')),
  entity_id bigint NOT NULL,
  op text NOT NULL CHECK (op IN ('create', 'update', 'merge', 'undo')),
  before jsonb,
  after jsonb,
  job_id bigint,
  actor_user_id bigint,
  at timestamptz NOT NULL DEFAULT now()
);"""

# Synthetic data. Ids start at 1 in a fresh scratch database, so the parent and edge arithmetic
# below points at rows that exist. Requires edges point to lower ids, except the seeded cycle.
SEED_STATEMENTS: list[tuple[str, tuple[Any, ...]]] = [
    (
        "INSERT INTO kg_sources (user_id, page_key, url) "
        "SELECT 1, 'page-' || g, 'https://example.test/p/' || g FROM generate_series(1, %s) g",
        (SOURCE_COUNT,),
    ),
    (
        "INSERT INTO kg_topics (parent_id, name, norm_name) SELECT "
        "CASE WHEN g = 1 THEN NULL ELSE (g - 2) / 3 + 1 END, 'topic ' || g, 'topic ' || g "
        "FROM generate_series(1, %s) g",
        (TOPIC_COUNT,),
    ),
    (
        "INSERT INTO kg_concepts (name, norm_name, trust) SELECT 'concept ' || g, 'concept ' || g, "
        "CASE WHEN mod(g, 5) = 0 THEN 'solid' ELSE 'provisional' END "
        "FROM generate_series(1, %s) g",
        (CONCEPT_COUNT,),
    ),
    (
        "INSERT INTO kg_concept_topics (concept_id, topic_id) "
        "SELECT g, 1 + mod(g * 7, %s) FROM generate_series(1, %s) g ON CONFLICT DO NOTHING",
        (TOPIC_COUNT, CONCEPT_COUNT),
    ),
    (
        "INSERT INTO kg_concept_topics (concept_id, topic_id) "
        "SELECT g, 1 + mod(g * 13 + 5, %s) FROM generate_series(1, %s) g ON CONFLICT DO NOTHING",
        (TOPIC_COUNT, CONCEPT_COUNT),
    ),
    (
        "INSERT INTO kg_aliases (concept_id, alias, norm_alias) "
        "SELECT g, 'alias ' || g, 'alias ' || g FROM generate_series(1, %s) g",
        (CONCEPT_COUNT,),
    ),
    (
        "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, identity_key) "
        "SELECT 1 + mod(g, %s), 'question ' || g, 'answer ' || g, 'quote ' || g, "
        "CASE WHEN mod(g, 3) = 0 THEN 'core' ELSE 'detail' END, "
        "(ARRAY['recall', 'why', 'apply', 'compare'])[1 + mod(g, 4)], 'question ' || g "
        "FROM generate_series(1, %s) g",
        (CONCEPT_COUNT, POINT_COUNT),
    ),
    (
        "INSERT INTO kg_point_sources (point_id, source_id) "
        "SELECT g, 1 + mod(g, %s) FROM generate_series(1, %s) g",
        (SOURCE_COUNT, POINT_COUNT),
    ),
    (
        "INSERT INTO kg_contexts (concept_id, source_id, text) "
        "SELECT g, 1 + mod(g, %s), 'context ' || g FROM generate_series(1, %s) g",
        (SOURCE_COUNT, CONCEPT_COUNT),
    ),
    (
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind, source_id) "
        "SELECT g, g / 2, 'requires', 1 FROM generate_series(2, %s) g",
        (CONCEPT_COUNT,),
    ),
    (
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind, source_id) "
        "SELECT g, g / 3, 'requires', 1 FROM generate_series(3, %s) g WHERE g / 3 <> g / 2",
        (CONCEPT_COUNT,),
    ),
    (
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind, source_id) "
        "SELECT g, g + 1, 'related', 1 FROM generate_series(1, %s) g",
        (CONCEPT_COUNT - 1,),
    ),
    # Seeded cycle: concept 1 requires the last concept, which requires its halves down to 1.
    (
        "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind, source_id) "
        "VALUES (1, %s, 'requires', 1)",
        (CONCEPT_COUNT,),
    ),
    (
        "CREATE TEMP TABLE spike_progress AS SELECT g AS id, 1 + mod(g, %s) AS point_id, "
        "mod(g, 7) AS score FROM generate_series(1, %s) g",
        (POINT_COUNT, PROGRESS_COUNT),
    ),
    ("ANALYZE", ()),
]

SUBTREE_SQL = """WITH RECURSIVE subtree (id) AS (
  SELECT id FROM kg_topics WHERE id = %s
  UNION
  SELECT t.id FROM kg_topics t JOIN subtree s ON t.parent_id = s.id
) SELECT count(*) FROM subtree"""

# UNION (not UNION ALL) drops repeated ids, so the walk ends even when the requires edges form a cycle.
PREREQ_SQL = """WITH RECURSIVE closure (id) AS (
  SELECT to_concept_id FROM kg_edges WHERE from_concept_id = %s AND kind = 'requires'
  UNION
  SELECT e.to_concept_id FROM kg_edges e JOIN closure c ON e.from_concept_id = c.id
  WHERE e.kind = 'requires'
) SELECT array_agg(id) FROM closure"""

ROLLUP_SQL = """SELECT t.id AS topic_id, count(*) AS answers, sum(pr.score) AS score
FROM spike_progress pr
JOIN kg_points kp ON kp.id = pr.point_id
JOIN kg_concepts kc ON kc.id = kp.concept_id
JOIN kg_concept_topics ct ON ct.concept_id = kc.id
JOIN kg_topics t ON t.id = ct.topic_id
GROUP BY t.id"""

RELATION_BYTES_SQL = """SELECT COALESCE(sum(pg_total_relation_size(c.oid)), 0)::bigint
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND left(c.relname, 3) = 'kg_'"""

TABLE_NAMES_SQL = """SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND left(table_name, 3) = 'kg_' ORDER BY table_name"""

CONCEPT_MD5_SQL = "SELECT md5(string_agg(c::text, '|' ORDER BY c.id)) FROM kg_concepts c"
CONCEPT_JSON_SQL = "SELECT to_jsonb(c) FROM kg_concepts c WHERE c.id = %s"
SCRATCH_LEFTOVER_SQL = (
    "SELECT datname FROM pg_database WHERE datname LIKE %s ESCAPE '\\' ORDER BY datname"
)


@dataclass(frozen=True, slots=True)
class CheckResult:
    """One row of the result table: a check, its verdict and one number."""

    name: str
    passed: bool
    number: str
    detail: str

    @property
    def verdict(self) -> str:
        return "PASS" if self.passed else "FAIL"


@dataclass(frozen=True, slots=True)
class Target:
    """Where the dev server runs: a local Postgres or the Docker container of scripts/dev/pg.sh."""

    cfg: Config
    mode: str
    container: str

    def tool_prefix(self) -> list[str]:
        """Argument prefix that runs a Postgres client tool on the server side."""
        if self.mode == "docker":
            return [DOCKER_TOOL, "exec", "-i", self.container]
        return []

    def connection_args(self) -> list[str]:
        """Connection arguments for pg_dump and pg_restore: user, and host and port when local."""
        user = str(self.cfg.get("database", "user"))
        if self.mode == "docker":
            return ["-U", user]
        host = str(self.cfg.get("database", "host"))
        port = str(self.cfg.get("database", "port"))
        return ["-h", host, "-p", port, "-U", user]


def detect_target(cfg: Config) -> Target:
    """Use the Docker container when scripts/dev/pg.sh runs one, else the local server."""
    container = f"{LOCAL_PG_CONTAINER_PREFIX}{cfg.get('database', 'port')}"
    try:
        listed = subprocess.run(
            [DOCKER_TOOL, "ps", "--filter", f"name=^{container}$", "--format", "{{.Names}}"],
            capture_output=True,
            check=False,
            text=True,
        )
    except OSError:
        return Target(cfg, "local", container)
    if listed.stdout.strip() == container:
        return Target(cfg, "docker", container)
    return Target(cfg, "local", container)


def run_process(args: Sequence[str], stdin: IO[bytes] | None = None) -> bytes:
    """Run a command without a shell and return its stdout. A non-zero exit raises with stderr."""
    proc = subprocess.run(list(args), stdin=stdin, capture_output=True, check=False)
    if proc.returncode != 0:
        message = proc.stderr.decode(errors="replace").strip()
        raise RuntimeError(f"{args[0]} exited {proc.returncode}: {message}")
    return proc.stdout


def server_rss_bytes(target: Target) -> int:
    """Sum of the resident set size of the server processes, in bytes.

    Local mode counts every postgres process on the host, not one cluster."""
    if target.mode == "docker":
        # docker top needs the PID column; the RSS value is the last field of each row.
        args = [DOCKER_TOOL, "top", target.container, "-o", "pid,rss"]
    else:
        args = ["ps", "-C", "postgres", "-o", "rss="]
    output = run_process(args).decode()
    kilobytes = [
        int(fields[-1])
        for fields in (line.split() for line in output.splitlines())
        if fields and fields[-1].isdigit()
    ]
    return sum(kilobytes) * BYTES_PER_KIB


def table_counts(conn: psycopg.Connection[Any]) -> dict[str, int]:
    """Row count of every kg_ table in the database behind `conn`."""
    names = [str(row[0]) for row in conn.execute(TABLE_NAMES_SQL).fetchall()]
    counts: dict[str, int] = {}
    for name in names:
        query = sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(name))
        counts[name] = int(conn.execute(query).fetchone()[0])
    return counts


def seed(conn: psycopg.Connection[Any]) -> None:
    """Load the synthetic data set and commit it, so pg_dump in another session sees it."""
    for statement, params in SEED_STATEMENTS:
        conn.execute(statement, params)
    conn.commit()


def check_subtree(conn: psycopg.Connection[Any]) -> CheckResult:
    expected = int(conn.execute("SELECT count(*) FROM kg_topics").fetchone()[0])
    started = time.perf_counter()
    found = int(conn.execute(SUBTREE_SQL, (ROOT_TOPIC_ID,)).fetchone()[0])
    elapsed_ms = (time.perf_counter() - started) * MS_PER_SECOND
    passed = found == expected and elapsed_ms < SUBTREE_LIMIT_MS
    return CheckResult(
        "subtree (recursive CTE over kg_topics)",
        passed,
        f"{elapsed_ms:.1f} ms",
        f"{found} of {expected} topics under root {ROOT_TOPIC_ID}; limit {SUBTREE_LIMIT_MS:.0f} ms",
    )


def check_prerequisites(conn: psycopg.Connection[Any]) -> CheckResult:
    """Closure over requires edges from the last concepts. Concept 1 is in every closure (the seeded cycle)."""
    slowest_ms = 0.0
    sizes: list[int] = []
    reaches_cycle = True
    for start in range(CONCEPT_COUNT, CONCEPT_COUNT - CLOSURE_STARTS, -1):
        started = time.perf_counter()
        row = conn.execute(PREREQ_SQL, (start,)).fetchone()
        slowest_ms = max(slowest_ms, (time.perf_counter() - started) * MS_PER_SECOND)
        ids = list(row[0] or []) if row else []
        sizes.append(len(ids))
        reaches_cycle = reaches_cycle and ROOT_CONCEPT_ID in ids
    passed = reaches_cycle and slowest_ms < PREREQ_LIMIT_MS
    return CheckResult(
        "transitive prerequisites (cycle-safe recursive CTE over requires)",
        passed,
        f"{slowest_ms:.1f} ms",
        f"{len(sizes)} starts, closure sizes {min(sizes)} to {max(sizes)}, "
        f"seeded cycle ends and reaches concept {ROOT_CONCEPT_ID}: {reaches_cycle}",
    )


def concept_json(conn: psycopg.Connection[Any], concept_id: int) -> Any:
    return conn.execute(CONCEPT_JSON_SQL, (concept_id,)).fetchone()[0]


def check_merge_undo(conn: psycopg.Connection[Any]) -> CheckResult:
    """Merge one concept into another, then undo it (D7). The concept rows must match the start."""
    before_md5 = conn.execute(CONCEPT_MD5_SQL).fetchone()[0]
    with conn.transaction():
        before = concept_json(conn, MERGE_LOSER_ID)
        conn.execute(
            "UPDATE kg_concepts SET merged_into = %s WHERE id = %s",
            (MERGE_WINNER_ID, MERGE_LOSER_ID),
        )
        merge_id = conn.execute(
            "INSERT INTO kg_merges (entity, canonical_id, merged_id) "
            "VALUES ('concept', %s, %s) RETURNING id",
            (MERGE_WINNER_ID, MERGE_LOSER_ID),
        ).fetchone()[0]
        merged = concept_json(conn, MERGE_LOSER_ID)
        conn.execute(
            "INSERT INTO kg_versions (entity, entity_id, op, before, after) "
            "VALUES ('concept', %s, 'merge', %s, %s)",
            (MERGE_LOSER_ID, Jsonb(before), Jsonb(merged)),
        )
    with conn.transaction():
        conn.execute("UPDATE kg_concepts SET merged_into = NULL WHERE id = %s", (MERGE_LOSER_ID,))
        conn.execute("UPDATE kg_merges SET undone_at = now() WHERE id = %s", (merge_id,))
        restored = concept_json(conn, MERGE_LOSER_ID)
        conn.execute(
            "INSERT INTO kg_versions (entity, entity_id, op, before, after) "
            "VALUES ('concept', %s, 'undo', %s, %s)",
            (MERGE_LOSER_ID, Jsonb(merged), Jsonb(restored)),
        )
    after_md5 = conn.execute(CONCEPT_MD5_SQL).fetchone()[0]
    version_rows = int(
        conn.execute(
            "SELECT count(*) FROM kg_versions WHERE entity_id = %s", (MERGE_LOSER_ID,)
        ).fetchone()[0]
    )
    undone = int(
        conn.execute(
            "SELECT count(*) FROM kg_merges WHERE id = %s AND undone_at IS NOT NULL", (merge_id,)
        ).fetchone()[0]
    )
    rows_equal = before_md5 == after_md5
    passed = rows_equal and version_rows == 2 and undone == 1
    return CheckResult(
        "merge and undo round trip (D7)",
        passed,
        f"{version_rows} version rows",
        f"concept rows equal after undo: {rows_equal}; kg_merges row undone: {undone == 1}",
    )


def check_rollup(conn: psycopg.Connection[Any]) -> CheckResult:
    started = time.perf_counter()
    rows = conn.execute(ROLLUP_SQL).fetchall()
    elapsed_ms = (time.perf_counter() - started) * MS_PER_SECOND
    passed = bool(rows) and elapsed_ms < ROLLUP_LIMIT_MS
    return CheckResult(
        "progress roll-up (points to concept to topic)",
        passed,
        f"{elapsed_ms:.1f} ms",
        f"{len(rows)} topics from {PROGRESS_COUNT} progress rows; limit {ROLLUP_LIMIT_MS:.0f} ms",
    )


def check_memory(conn: psycopg.Connection[Any], target: Target) -> CheckResult:
    relation_bytes = int(conn.execute(RELATION_BYTES_SQL).fetchone()[0])
    rss_bytes = server_rss_bytes(target)
    passed = relation_bytes < WEB_VM_MEMORY_BYTES and rss_bytes < WEB_VM_MEMORY_BYTES
    return CheckResult(
        "memory (sum of process RSS and kg_ relation size against the 3.4 GB web VM)",
        passed,
        f"{rss_bytes / BYTES_PER_MB:.0f} MB sum of process RSS"
        + ("" if target.mode == "docker" else " (all postgres on host)"),
        f"kg_ relations {relation_bytes / BYTES_PER_MB:.1f} MB total; limit {WEB_VM_MEMORY_BYTES / BYTES_PER_GB:.1f} GB",
    )


def check_backup_restore(
    target: Target,
    source_name: str,
    restore_name: str,
    source: psycopg.Connection[Any],
    work_dir: Path,
) -> CheckResult:
    """pg_dump -Fc of the source, pg_restore into the second scratch database, row counts compared."""
    dump_path = work_dir / f"{source_name}.dump"
    started = time.perf_counter()
    dump_bytes = run_process(
        [
            *target.tool_prefix(),
            "pg_dump",
            "-Fc",
            "--no-owner",
            *target.connection_args(),
            "-d",
            source_name,
        ]
    )
    dump_path.write_bytes(dump_bytes)
    with dump_path.open("rb") as dump_file:
        run_process(
            [
                *target.tool_prefix(),
                "pg_restore",
                "--no-owner",
                *target.connection_args(),
                "-d",
                restore_name,
            ],
            stdin=dump_file,
        )
    elapsed_s = time.perf_counter() - started
    source_counts = table_counts(source)
    with connect(target.cfg, restore_name) as restored:
        restored_counts = table_counts(restored)
    equal = source_counts == restored_counts and sum(source_counts.values()) > 0
    return CheckResult(
        "backup and restore (pg_dump -Fc, pg_restore into a second scratch database)",
        equal,
        f"{len(dump_bytes) / BYTES_PER_MB:.2f} MB dump",
        f"{sum(source_counts.values())} rows in {len(source_counts)} kg_ tables, equal after restore: "
        f"{equal}; dump and restore took {elapsed_s:.2f} s",
    )


def run_checks(
    cfg: Config,
    target: Target,
    run_id: str,
    created: list[str],
    work_dir: Path,
) -> tuple[list[CheckResult], str]:
    """Create and seed the scratch database, run every check. `created` collects names to drop."""
    source_name = f"{SCRATCH_PREFIX}_{run_id}"
    restore_name = f"{SCRATCH_PREFIX}_restore_{run_id}"
    created.append(source_name)
    create_database(cfg, source_name)
    with connect(cfg, source_name) as conn:
        conn.execute(DRAFT_SQL)
        seed(conn)
        version = str(conn.execute("SHOW server_version").fetchone()[0])
        results = [
            check_subtree(conn),
            check_prerequisites(conn),
            check_merge_undo(conn),
            check_rollup(conn),
            check_memory(conn, target),
        ]
        conn.commit()
        created.append(restore_name)
        create_database(cfg, restore_name)
        results.append(check_backup_restore(target, source_name, restore_name, conn, work_dir))
    return results, version


def like_prefix(text: str) -> str:
    # LIKE pattern matching text as a prefix; escapes the LIKE wildcards _ and % in it.
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return escaped + "%"


def leftover_scratch_databases(cfg: Config) -> list[str]:
    with connect(cfg) as conn:
        return [
            str(row[0])
            for row in conn.execute(SCRATCH_LEFTOVER_SQL, (like_prefix(SCRATCH_PREFIX),)).fetchall()
        ]


def render_doc(
    results: list[CheckResult],
    version: str,
    target: Target,
) -> str:
    """The result doc: one table row per check, then the draft SQL as the last block."""
    lines = [
        "# Graph store spike (D2)",
        "",
        f"Server: Postgres {version}, mode {target.mode}"
        + (", image as set by scripts/dev/pg.sh" if target.mode == "docker" else "")
        + ". "
        f"Synthetic data: {CONCEPT_COUNT} concepts, {TOPIC_COUNT} topics, {POINT_COUNT} points, "
        f"{PROGRESS_COUNT} progress rows in a temp table.",
        "",
        "Thresholds: subtree and prerequisites under "
        f"{SUBTREE_LIMIT_MS:.0f} ms, roll-up under {ROLLUP_LIMIT_MS:.0f} ms, memory under "
        f"{WEB_VM_MEMORY_BYTES / BYTES_PER_GB:.1f} GB. Generated by scripts/spike/graph_store_spike.py.",
        "",
        "| Check | Verdict | Number | Detail |",
        "|---|---|---|---|",
    ]
    lines += [f"| {r.name} | {r.verdict} | {r.number} | {r.detail} |" for r in results]
    lines += ["", "## Final draft SQL", "", "```sql", DRAFT_SQL, "```", ""]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Graph store spike on the dev Postgres (D2).")
    parser.add_argument("--out", type=Path, required=True, help="result doc to write")
    args = parser.parse_args(argv)
    cfg = load_config()
    target = detect_target(cfg)
    run_id = uuid.uuid4().hex[:8]
    created: list[str] = []
    with tempfile.TemporaryDirectory(prefix=f"{SCRATCH_PREFIX}_") as work:
        try:
            results, version = run_checks(cfg, target, run_id, created, Path(work))
        finally:
            for name in reversed(created):
                drop_database(cfg, name)
    leftover = leftover_scratch_databases(cfg)
    results.append(
        CheckResult(
            f"cleanup (no {SCRATCH_PREFIX} database left on the server)",
            not leftover,
            f"{len(leftover)} left",
            "scratch databases and dump file removed at exit",
        )
    )
    args.out.write_text(render_doc(results, version, target), encoding="utf-8")
    for result in results:
        print(f"{result.verdict} {result.name}: {result.number}")
    return 0 if all(result.passed for result in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
