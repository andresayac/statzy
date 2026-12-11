/** Memory with consent: a person's notes for the assistant, and notes for the team's guides waiting for a lead. */

/** What a person asked the assistant to keep in mind about them, in their words. */
export interface PersonalNotes {
  text: string;
  updated_at: string;
}

/** A rule of the team's data proposed in a conversation, for a lead to add to a guide or reject. */
export interface GuideSuggestion {
  id: string;
  /** The guide it was proposed for; null leaves it to the lead (the team's notes guide by default). */
  guide: string | null;
  text: string;
  why: string | null;
  /** Who was asking when it was proposed, and in which conversation. */
  by: string | null;
  conversation_id: string | null;
  created_at: string;
  status: 'pending' | 'accepted' | 'rejected';
  /** The guide it was added to. */
  added_to: string | null;
  decided_by: string | null;
  decided_at: string | null;
}
