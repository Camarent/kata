import type { JSX } from "preact";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { MAX_JOB_POLLS, POLL_MS } from "../../config";
import { CoreHttpError } from "../../coreClientErrors";
import type { StudyOfferOut, StudyOffersOut } from "../../coreClientStudyFront";
import { mountPreact } from "../jsx/mount";
import { BackButton } from "./backButton";

/** Texts of the transcript screen. `tooLarge` is the refusal the core sends over its transcript cap (413). */
export const TEXT_TRANSCRIPTS = {
  title: "Transcripts",
  paste: "Paste a transcript",
  pick: "Or pick a text file",
  send: "Send",
  offers: "Offers",
  none: "No offers yet.",
  accept: "Accept",
  dismiss: "Dismiss",
  tooLarge: "This transcript is too long to send. Shorten it and try again.",
  failed: "Could not send the transcript. Try again.",
  back: "Back",
} as const;

/** HTTP status of a transcript over the core cap. */
const HTTP_PAYLOAD_TOO_LARGE = 413;

/** Job status while the core has not finished the offers. */
const JOB_PENDING = "pending";

/** Label of the link that opens this screen from the settings home. */
export const TEXT_TRANSCRIPTS_LINK = TEXT_TRANSCRIPTS.title;

/** What the screen needs: the transcript client methods, one per call it makes. */
export interface TranscriptsProps {
  /** Queues the text as a transcript; resolves with the job id to poll. */
  send: (text: string) => Promise<number>;
  /** The offers of a queued job; `status` stays "pending" until the job is done. */
  fetchOffers: (jobId: number) => Promise<StudyOffersOut>;
  accept: (offerId: number) => Promise<StudyOfferOut>;
  dismiss: (offerId: number) => Promise<StudyOfferOut>;
  /** Delay between offer polls in milliseconds; the default is POLL_MS. */
  pollMs?: number;
  /** Returns to the settings home; the Back button is drawn only when given. */
  onBack?: () => void;
}

/** Error text of a refused send: the over-cap text for a 413, the general text otherwise. */
function sendErrorText(err: unknown): string {
  return err instanceof CoreHttpError && err.status === HTTP_PAYLOAD_TOO_LARGE
    ? TEXT_TRANSCRIPTS.tooLarge
    : TEXT_TRANSCRIPTS.failed;
}

/** Reads the first chosen file as text; resolves with null when no file is chosen. */
async function readPickedFile(file: File | undefined): Promise<string | null> {
  if (file === undefined) return null;
  return file.text();
}

/** Transcript screen: paste or pick a text file, send it, then accept or dismiss each offer. */
function TranscriptsView({
  send,
  fetchOffers,
  accept,
  dismiss,
  pollMs = POLL_MS,
  onBack,
}: TranscriptsProps): JSX.Element {
  const [text, setText] = useState("");
  const [jobId, setJobId] = useState<number | null>(null);
  const [offers, setOffers] = useState<StudyOfferOut[]>([]);
  const [message, setMessage] = useState("");

  // A redraw passes a new fetchOffers: the poll reads the latest one, so a redraw does not restart the poll.
  const fetcher = useRef(fetchOffers);
  fetcher.current = fetchOffers;

  // Poll the queued job until it leaves "pending", then show its offers.
  useEffect(() => {
    if (jobId === null) return undefined;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const poll = (): void => {
      fetcher.current(jobId).then(
        (out) => {
          if (!alive) return;
          if (out.status === JOB_PENDING) {
            polls += 1;
            if (polls >= MAX_JOB_POLLS) {
              setMessage(TEXT_TRANSCRIPTS.failed);
              return;
            }
            timer = setTimeout(poll, pollMs);
            return;
          }
          setOffers(out.offers);
        },
        () => {
          if (alive) setMessage(TEXT_TRANSCRIPTS.failed);
        },
      );
    };
    poll();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [jobId, pollMs]);

  const submit = (body: string): void => {
    if (body.trim() === "") return;
    send(body).then(
      (id) => {
        setMessage("");
        setOffers([]);
        setJobId(id);
      },
      (err: unknown) => setMessage(sendErrorText(err)),
    );
  };

  const onPick = (event: Event): void => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    readPickedFile(file).then(
      (body) => {
        if (body === null) return;
        setText(body);
        submit(body);
      },
      () => setMessage(TEXT_TRANSCRIPTS.failed),
    );
  };

  // Replaces one row with the status the core returned for it.
  const update = (next: StudyOfferOut): void => {
    setOffers((rows) =>
      rows.map((row) => (row.offer_id === next.offer_id ? next : row)),
    );
  };

  const act = (
    call: (id: number) => Promise<StudyOfferOut>,
    id: number,
  ): void => {
    call(id).then(update, () => setMessage(TEXT_TRANSCRIPTS.failed));
  };

  return (
    <section class="transcripts">
      <h2>{TEXT_TRANSCRIPTS.title}</h2>
      <BackButton label={TEXT_TRANSCRIPTS.back} onBack={onBack} />
      <label>
        {TEXT_TRANSCRIPTS.paste}
        <textarea
          class="transcript-text"
          value={text}
          onInput={(event) =>
            setText((event.currentTarget as HTMLTextAreaElement).value)
          }
        />
      </label>
      <button
        type="button"
        class="btn transcript-send"
        onClick={() => submit(text)}
      >
        {TEXT_TRANSCRIPTS.send}
      </button>
      <label>
        {TEXT_TRANSCRIPTS.pick}
        <input
          type="file"
          accept=".txt,.md,text/plain"
          class="transcript-file"
          onChange={onPick}
        />
      </label>
      {message === "" ? null : (
        <p class="transcript-message" role="status">
          {message}
        </p>
      )}
      <section class="transcript-offers">
        <h3>{TEXT_TRANSCRIPTS.offers}</h3>
        {jobId !== null && offers.length === 0 ? (
          <p>{TEXT_TRANSCRIPTS.none}</p>
        ) : null}
        <ul>
          {offers.map((offer) => (
            <li
              key={offer.offer_id}
              class="transcript-offer"
              data-status={offer.status}
            >
              <strong>{offer.concept_name}</strong>
              <span>{offer.why}</span>
              <button
                type="button"
                class="btn accept-offer"
                onClick={() => act(accept, offer.offer_id)}
              >
                {TEXT_TRANSCRIPTS.accept}
              </button>
              <button
                type="button"
                class="btn dismiss-offer"
                onClick={() => act(dismiss, offer.offer_id)}
              >
                {TEXT_TRANSCRIPTS.dismiss}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}

/** Transcript screen: returns the element to append. The caller passes the transcript client methods. */
export function renderTranscripts(props: TranscriptsProps): HTMLElement {
  return mountPreact(TranscriptsView, props);
}

/** Unmounts a screen made by renderTranscripts: its poll stops and its queued job state is dropped. */
export function unmountTranscripts(host: HTMLElement): void {
  render(null, host);
}
