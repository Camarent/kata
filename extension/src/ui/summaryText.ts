/** Labels of the knowledge summary topic list, shared by the panel and the card. */

/** Heading of the topic list: says what the list is and what each row counts. */
export const TOPIC_LIST_HEADING = "Topics found on this page, with the concepts each holds";

/** Row count label: "1 concept on this page" for one, "N concepts on this page" otherwise. */
export function conceptCountLabel(count: number): string {
  return count === 1 ? "1 concept on this page" : `${count} concepts on this page`;
}
