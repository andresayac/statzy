/** Verified answers: the figures a reference question's answer must give again, and how a new answer compares. */

/** same: every expected figure is in the new answer's evidence; differs: some are not; failed: no answer to compare. */
export type Verdict = 'same' | 'differs' | 'failed';

/** A figure a verified answer must give again: its name, its value, and how far from it still counts (percent). */
export interface ExpectedFigure {
  label: string;
  value: number;
  tolerance: number;
}

/** An expected figure against a new answer: the closest number its evidence gives within the tolerance, or null. */
export interface ComparedFigure {
  label: string;
  expected: number;
  tolerance: number;
  found: number | null;
}

/** A number of the evidence a reference answer cites, a lead may choose as an expected figure. */
export interface FigureCandidate {
  evidence: string;
  row: number;
  column: string;
  label: string;
  value: number;
}
