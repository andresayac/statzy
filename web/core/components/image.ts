import { define } from '../define';
import { addTitle } from '../shared/dom';

// ---- pt-image ----------------------------------------------------------------

/** Lowest and tallest an image is drawn, in px, whatever its height says. */
const MIN_HEIGHT = 24;
const MAX_HEIGHT = 800;

/*
 * An image uploaded to the dashboard (a logo, a photo, a diagram), which the
 * page sends with it as a data: address: the frame loads nothing from anywhere.
 * Without its image (not uploaded yet, or taken away) its place says so.
 */
define('pt-image', {
  render: function (ctx) {
    addTitle(ctx);
    const url = ctx.asset(ctx.attr('src'));
    const asked = ctx.number('height', 0);
    const height = asked > 0 ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, asked)) : 0;
    const align = ctx.attr('align') === 'center' || ctx.attr('align') === 'right' ? ctx.attr('align') : 'left';
    const figure = document.createElement('figure');
    figure.className = 'pt-image pt-image-' + align;
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      // Empty for a decoration only: then screen readers pass over it.
      img.alt = ctx.attr('alt') || '';
      img.decoding = 'sync';
      if (height) {
        img.style.height = height + 'px';
        img.style.objectFit = ctx.attr('fit') === 'cover' ? 'cover' : 'contain';
        if (ctx.attr('fit') === 'cover') img.style.width = '100%';
      }
      figure.appendChild(img);
    } else {
      const missing = document.createElement('div');
      missing.className = 'pt-image-missing';
      missing.textContent = ctx.t('image.missing');
      if (height) missing.style.minHeight = height + 'px';
      figure.appendChild(missing);
    }
    const caption = ctx.attr('caption');
    if (caption) {
      const line = document.createElement('figcaption');
      line.textContent = caption;
      figure.appendChild(line);
    }
    ctx.el.appendChild(figure);
  },
});
