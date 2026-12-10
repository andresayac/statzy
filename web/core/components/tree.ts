import { define } from '../define';
import { addTitle, empty, truncatedNote } from '../shared/dom';
import { currenciesOf } from '../shared/format';
import { drillable, scrollable } from '../shared/interact';

// ---- pt-tree -------------------------------------------------------------

define('pt-tree', {
  render: function (ctx) {
    const table = ctx.data();
    const levels = ctx.list('levels');
    const valueCol = ctx.attr('value');
    const format = ctx.attr('format') || 'num';
    const rootLabel = ctx.attr('root');
    const headers = ctx.list('headers');
    const openLevels = ctx.number('open-levels', 99);
    const drill = ctx.attr('drill');
    /** The values of each level from the top down to a node: the inputs of its detail list. */
    function pathOf(node) {
      const inputs = Object.create(null);
      // Each node knows its level's column: a row that skips a level (empty value) does not shift the others.
      for (let n = node; n && n.depth > 0; n = n.parent) inputs[n.level] = n.label;
      return inputs;
    }

    // Build the tree in the order rows arrive. Children are found by their label in a Map:
    // a value such as "constructor" or "__proto__" is a label like any other.
    const root = { label: rootLabel || '', value: 0, children: [], index: new Map(), depth: 0, key: 'root', rows: [] };
    table.rows.forEach(function (r) {
      const v = ctx.toNumber(r[valueCol]) || 0;
      let node = root;
      node.value += v;
      node.rows.push(r);
      levels.forEach(function (col) {
        let label = r[col];
        if (label === null || label === undefined || label === '') return;
        label = String(label);
        // A value of one level is not the same node as the same value of another (after a skipped level).
        const id = col + '\u0001' + label;
        let child = node.index.get(id);
        if (!child) {
          child = { label: label, level: col, value: 0, children: [], index: new Map(), depth: node.depth + 1, key: node.key + '\u0002' + id, parent: node, rows: [] };
          node.index.set(id, child);
          node.children.push(child);
        }
        child.value += v;
        child.rows.push(r);
        node = child;
      });
    });

    // Bars take the color of their branch: the first level that splits into several groups.
    const palette = ctx.theme.series;
    const branchDepth = root.children.length > 1 ? 1 : 2;
    const branches = new Map();
    let nextColor = 0;
    function colorOf(node) {
      if (node.depth < branchDepth) return ctx.theme.color.accent;
      let b = node;
      while (b.depth > branchDepth) b = b.parent;
      if (!branches.has(b.key)) branches.set(b.key, palette[nextColor++ % palette.length]);
      return branches.get(b.key);
    }

    const collapsed = new Set();
    function setDefault(node) {
      if (node.depth >= openLevels && node.children.length) collapsed.add(node.key);
      node.children.forEach(setDefault);
    }
    setDefault(root);

    const titleEl = addTitle(ctx);
    if (!table.rows.length) return empty(ctx);

    const wrap = document.createElement('div');
    wrap.className = 'pt-tree';
    const tools = document.createElement('div');
    tools.className = 'pt-tree-tools';
    const openAll = document.createElement('button');
    openAll.type = 'button';
    openAll.textContent = ctx.t('tree.expandAll');
    const closeAll = document.createElement('button');
    closeAll.type = 'button';
    closeAll.textContent = ctx.t('tree.collapseAll');
    tools.appendChild(openAll);
    tools.appendChild(closeAll);
    // Expand and collapse all mean something only when a branch folds.
    if (root.children.some(function (c) { return c.children.length; })) wrap.appendChild(tools);
    const el = document.createElement('table');
    if (titleEl) el.setAttribute('aria-labelledby', titleEl.id);
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    [headers[0] || ctx.t('tree.level'), headers[1] || ctx.t('tree.value'), headers[2] || ctx.t('tree.pctTotal'), headers[3] || ctx.t('tree.pctParent'), ''].forEach(function (text, i) {
      const th = document.createElement('th');
      th.textContent = text;
      if (i > 0 && i < 4) th.className = 'num';
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    el.appendChild(thead);
    const tbody = document.createElement('tbody');
    el.appendChild(tbody);
    // A tree is as wide as its columns need: narrower than that it scrolls sideways, like a table.
    const scroll = scrollable(ctx, el, titleEl);
    wrap.appendChild(scroll.frame);
    ctx.el.appendChild(wrap);

    const total = root.value;
    const max = Math.max(total, 1);
    const mixedCache = new Map();
    function isMixed(node) {
      if (!mixedCache.has(node.key)) mixedCache.set(node.key, currenciesOf(ctx, format, node.rows).length > 1);
      return mixedCache.get(node.key);
    }
    // The rows are drawn again on every fold: the branch's button is found again
    // by its node, so the keyboard focus stays where the person left it.
    const toggles = new Map();
    function toggle(key) {
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      draw();
      const again = toggles.get(key);
      if (again) again.focus();
    }
    function draw() {
      tbody.textContent = '';
      toggles.clear();
      function addRow(node, depth) {
        const tr = document.createElement('tr');
        tr.className = 'pt-depth-' + depth + (node.children.length ? ' pt-parent' : '');
        const td = document.createElement('td');
        const label = document.createElement('div');
        label.className = 'pt-tree-label';
        label.style.paddingLeft = (depth * 16) + 'px';
        if (node.children.length) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'pt-tree-toggle';
          const isOpen = !collapsed.has(node.key);
          // A chevron drawn by the style sheet, turned when the branch is open.
          b.classList.toggle('open', isOpen);
          b.setAttribute('aria-expanded', String(isOpen));
          b.setAttribute('aria-label', ctx.t(isOpen ? 'tree.collapse' : 'tree.expand', { label: node.label }));
          b.addEventListener('click', function () { toggle(node.key); });
          toggles.set(node.key, b);
          label.appendChild(b);
        } else {
          const sp = document.createElement('span');
          sp.className = 'pt-tree-spacer';
          label.appendChild(sp);
        }
        // A plain table has no row levels: the level is read out before the label instead.
        if (depth > 0) {
          const level = document.createElement('span');
          level.className = 'pt-sr-only';
          level.textContent = ctx.t('tree.rowLevel', { n: depth + 1 }) + ', ';
          label.appendChild(level);
        }
        const text = document.createElement('span');
        text.textContent = node.label;
        label.appendChild(text);
        td.appendChild(label);
        tr.appendChild(td);
        // Shares of a total that mixes currencies mean nothing: they show as –.
        const parentValue = node.parent && !isMixed(node.parent) ? node.parent.value : null;
        const shareOfAll = total && !isMixed(root) && !isMixed(node);
        [ctx.format(node.value, format, node.rows),
         shareOfAll ? ctx.format(node.value / total, 'ratio') : '–',
         node.parent && node.parent !== root || (node.parent === root && rootLabel) ? (parentValue && !isMixed(node) ? ctx.format(node.value / parentValue, 'ratio') : '–') : ''
        ].forEach(function (value, i) {
          const c = document.createElement('td');
          c.className = 'num';
          if (i === 0 && drill && node.value) {
            const link = document.createElement('span');
            link.textContent = value;
            drillable(ctx, link, function () { ctx.drill(drill, pathOf(node), node.label); });
            c.appendChild(link);
          } else {
            c.textContent = value;
          }
          tr.appendChild(c);
        });
        const barCell = document.createElement('td');
        barCell.className = 'pt-tree-bar';
        const track = document.createElement('div');
        track.className = 'pt-tree-track';
        const fill = document.createElement('div');
        fill.className = 'pt-tree-fill';
        fill.style.width = Math.max(0, (node.value / max) * 100) + '%';
        fill.style.background = colorOf(node);
        // Below its branch a bar is lighter. By the node's level, as its color is: the rows' indent
        // starts one level later when there is no root row.
        if (node.depth > branchDepth) fill.style.opacity = '0.65';
        track.appendChild(fill);
        // Bars of amounts in different currencies cannot share a scale.
        if (!isMixed(root)) barCell.appendChild(track);
        tr.appendChild(barCell);
        tbody.appendChild(tr);
        if (!collapsed.has(node.key)) node.children.forEach(function (child) { addRow(child, depth + 1); });
      }
      if (rootLabel) addRow(root, 0);
      else root.children.forEach(function (child) { addRow(child, 0); });
      scroll.update();
    }
    openAll.addEventListener('click', function () {
      collapsed.clear();
      draw();
    });
    closeAll.addEventListener('click', function () {
      function close(node) {
        if (node.children.length && node !== root) collapsed.add(node.key);
        node.children.forEach(close);
      }
      collapsed.clear();
      close(root);
      draw();
    });
    draw();
    // Every level adds up rows: over a cut-off data source the totals are partial.
    truncatedNote(ctx, table, true);
  },
});
