import { titleAttr } from './attributes.js';
import type { ComponentManifest } from './types.js';

export const image: ComponentManifest = {
  tag: 'pt-image',
  title: 'Image',
  description:
    'A logo, a photo or a diagram, uploaded to this dashboard from the block’s settings (PNG, JPEG, WebP or GIF, up to 1 MB). Say in alt what it shows. The assistant cannot upload images: it adds the block and says which one to upload.',
  attributes: {
    src: {
      type: 'asset',
      description: 'The id of an image uploaded to this dashboard. Without one, its place asks for an image to be uploaded.',
    },
    alt: {
      type: 'string',
      required: true,
      description: 'What the image shows, for people who cannot see it; empty only for a decoration.',
    },
    caption: {
      type: 'string',
      description: 'A line under the image.',
    },
    height: {
      type: 'number',
      min: 24,
      max: 800,
      description: 'Height in pixels; the image keeps its proportions inside it. Default: its own size, at most as wide as the block.',
    },
    fit: {
      type: 'enum',
      values: ['contain', 'cover'],
      default: 'contain',
      description: 'With a height: contain shows all of it, cover fills the width and crops it.',
    },
    align: {
      type: 'enum',
      values: ['left', 'center', 'right'],
      default: 'left',
      description: 'Where it sits in its block when narrower than it.',
    },
    title: titleAttr('image'),
  },
  example: '<pt-image src="0123456789abcdef" alt="Company logo" height="64"></pt-image>',
};
