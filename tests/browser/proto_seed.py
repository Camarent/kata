"""Prototype sample data for the browser shot tests: one place for the names the shot files use.

Copied from the kata prototype's shared sample state (state.js, fresh()) and its sample page (app.js).
Plain constants, no network. Later shot files import these names and never write their own.
"""

from __future__ import annotations

from dataclasses import dataclass

# The sample page the prototype shows (app.js urlText) and the prototype's document title (index.html).
PAGE_TITLE = "kata prototype"
PAGE_URL = "https://docs.example.org/tcp-handshake"


@dataclass(frozen=True, slots=True)
class Concept:
    """One concept of the sample state: id, label, topic id and learning state (new, learning, known)."""

    concept_id: str
    label: str
    topic: str
    state: str


@dataclass(frozen=True, slots=True)
class Topic:
    """One topic of an area of the topic tree, with its display name."""

    topic_id: str
    name: str


@dataclass(frozen=True, slots=True)
class Area:
    """One area of the topic tree and its topics."""

    area_id: str
    name: str
    topics: tuple[Topic, ...]


AREAS: tuple[Area, ...] = (
    Area("net", "Networking", (Topic("tcp", "TCP"), Topic("udp", "UDP"), Topic("ip", "IP"))),
    Area("sec", "Security", (Topic("tls", "TLS"),)),
    Area("cloud", "Cloud", (Topic("vpc", "VPC"), Topic("iam", "IAM"))),
    Area("soft", "Software", (Topic("ui", "UI"),)),
)

CONCEPTS: tuple[Concept, ...] = (
    Concept("tcp", "TCP", "tcp", "known"),
    Concept("syn", "SYN", "tcp", "new"),
    Concept("ack", "ACK", "tcp", "learning"),
    Concept("hs", "Three-way handshake", "tcp", "new"),
    Concept("seq", "Sequence number", "tcp", "learning"),
    Concept("win", "Window", "tcp", "new"),
    Concept("retx", "Retransmission", "tcp", "new"),
    Concept("udp", "UDP", "udp", "known"),
    Concept("dgram", "Datagram", "udp", "known"),
    Concept("ipaddr", "IP address", "ip", "known"),
    Concept("ttl", "TTL", "ip", "learning"),
    Concept("frag", "Fragmentation", "ip", "new"),
    Concept("tlshs", "TLS handshake", "tls", "new"),
    Concept("cert", "Certificate", "tls", "learning"),
    Concept("vpc", "VPC", "vpc", "new"),
    Concept("subnet", "Subnet", "vpc", "new"),
    Concept("role", "Role", "iam", "new"),
    Concept("gwin", "Window", "ui", "new"),
)
CONCEPT_BY_ID: dict[str, Concept] = {concept.concept_id: concept for concept in CONCEPTS}

# Courses: the first has an exam (v1), the second is version 2 (course titles as the prototype shows them).
COURSE_TITLE = "TCP essentials"
COURSE_VERSION = 1
COURSE_HAS_EXAM = True
SECOND_COURSE_TITLE = "Subnetting basics"
SECOND_COURSE_VERSION = 2

LIST_NAMES: tuple[str, ...] = ("Networking basics", "Security later")

TRACK_NAME = "Network+ exam"
TRACK_GOAL = "Pass the exam by the end of March"
TRACK_DEADLINE = "2027-03-31"
SECOND_TRACK_NAME = "TCP course"
SECOND_TRACK_DEADLINE = "2027-01-31"
TRACK_SOURCES: tuple[str, ...] = (
    "Network+ study guide.pdf",
    "TCP essentials",
    "How TCP opens a connection",
)

SITES: tuple[str, ...] = ("docs.example.net", "wiki.example.org", "blog.example.com")

# Quiz questions from the prototype's question bank, and the exam pool.
QUIZ_QUESTIONS: tuple[str, ...] = (
    "Which flag does a client set on the first segment it sends to a server?",
    "Which flags are set on the second segment of a TCP connection setup?",
    "Segments arrive out of order. What does the receiver use to rebuild the byte stream?",
    "A receiver is running out of buffer space. What can it shrink to slow the sender?",
    "How does UDP begin sending data to a host?",
    "A packet is stuck in a routing loop. Which header field ends its life after a fixed number of hops?",
    "Before application data crosses a secure connection, what do both ends establish?",
)
EXAM_QUESTIONS: tuple[str, ...] = (
    "Which flag does a client set on the first segment it sends?",
    "A receiver has taken in 500 bytes. Which header flag tells the sender so?",
    "In which order do the segments of a connection setup arrive?",
    "Which header field lets a receiver detect a missing segment?",
)

# Jokes from the prototype's joke bank.
JOKES: tuple[str, ...] = (
    "Why did the packet go to therapy? It had too many unresolved headers.",
    "A SYN walks into a bar. The bar says: I was expecting you.",
    "UDP jokes are great. I do not care if you get them.",
)

# The prototype's ignored list is empty; this concept label stands in for one ignored item.
IGNORED_CONCEPT_LABEL = "Window"
