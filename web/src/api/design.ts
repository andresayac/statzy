/** Design systems: an organization's looks for dashboards. */

import type { DesignTokens } from '../../../src/shared/design';
import type { Look } from '../../../src/shared/template';

export type { Look, DesignTokens };

/** A design system of the organization: its id (what a dashboard's look names), its name and its tokens. */
export interface DesignSystemInfo {
  id: string;
  name: string;
  tokens: DesignTokens;
}

/** A design system as its organization's admins see it. */
export interface DesignSystem extends DesignSystemInfo {
  updated_at: string;
  updated_by: string | null;
  /** Teams that have it as their default. */
  teams: string[];
}

/** The design systems a team's dashboards can pick, and the team's default (null: the platform's look). */
export interface DesignChoices {
  default: string | null;
  systems: DesignSystemInfo[];
}

/** A design system read from a picture, to review before saving. */
export interface DesignSuggestion {
  name: string;
  tokens: DesignTokens;
  /** What the assistant saw, in the person's language. */
  notes: string;
  /** What the platform changed: accent_contrast (darkened to be read), palette (filled out), or a choice it did not know. */
  fixed: string[];
}
