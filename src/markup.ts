import { DomHandler, isTag, type Document, type DomHandlerOptions } from 'domhandler';
import { Parser, type ParserOptions } from 'htmlparser2';
import { UserError } from './errors.js';

/**
 * Markup (HTML, or XML with xmlMode) read into a tree, within a depth.
 *
 * htmlparser2 keeps the tags it has open in an array it adds to at the front
 * (unshift): each tag opened inside the others moves all of them, so a text of
 * nothing but opening tags costs the square of its length. A megabyte of them
 * held the process for about 15 seconds, every other request waiting, and a
 * SAML answer is read before anyone signs in. The trees are then walked by
 * recursion, which one deep enough overflows. No page and no provider's answer
 * nests anywhere near this deep: reading stops past it, after a few hundred
 * tags at most, and says so.
 */
export const MAX_MARKUP_DEPTH = 300;

/** The outermost element around the one past the depth, to say where it is. */
export interface Outermost {
  name: string;
  attribs: Record<string, string>;
}

/** Markup that nests deeper than it may: nothing of it is read. */
export class MarkupTooDeep extends UserError {
  constructor(
    readonly max: number,
    readonly outermost: Outermost | null,
  ) {
    super(`The markup nests elements more than ${max} deep.`, 'invalid', 'markup.too_deep', { p1: max });
  }
}

/** A tree builder that stops the parser at the first element past the depth. */
class Bounded extends DomHandler {
  tooDeep = false;
  outermost: Outermost | null = null;
  stop: () => void = () => undefined;

  constructor(
    private readonly max: number,
    options: DomHandlerOptions,
  ) {
    super(undefined, options);
  }

  override onopentag(name: string, attribs: Record<string, string>): void {
    // The stack holds the document and the elements open in it.
    if (this.tagStack.length > this.max) {
      this.tooDeep = true;
      const top = this.tagStack[1];
      if (top && isTag(top)) this.outermost = { name: top.name, attribs: { ...top.attribs } };
      this.stop();
      return;
    }
    super.onopentag(name, attribs);
  }
}

/**
 * parseDocument of htmlparser2, refusing markup that nests deeper than max
 * (MarkupTooDeep) before its cost grows: the parser stops at that element.
 */
export function parseMarkup(text: string, options: ParserOptions & DomHandlerOptions = {}, max = MAX_MARKUP_DEPTH): Document {
  const handler = new Bounded(max, options);
  const parser = new Parser(handler, options);
  handler.stop = () => parser.pause();
  parser.write(text);
  if (handler.tooDeep) throw new MarkupTooDeep(max, handler.outermost);
  parser.end();
  return handler.root;
}
