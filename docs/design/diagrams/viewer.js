// Renders docs/design/diagrams/diagrams.json with d3 v7 (vendored as d3.v7.min.js).
// All text goes through .text(), never innerHTML, so diagram content can't inject markup.
/* global d3 */
(function () {
  'use strict';

  const GROUPS = {
    decision: { label: 'Decision', fill: '#30176E', text: '#FFFDFA' },
    chosen: { label: 'Chosen', fill: '#6983FF', text: '#FFFDFA' },
    rejected: { label: 'Rejected', fill: '#E0A2AF', text: '#1A2026' },
    rule: { label: 'Rule', fill: '#BCB5E7', text: '#1A2026' },
    client: { label: 'Client', fill: '#F7FBFE', text: '#1A2026' },
    edge: { label: 'Edge / network', fill: '#D3DDE7', text: '#1A2026' },
    app: { label: 'Application', fill: '#FFFDFA', text: '#1A2026' },
    worker: { label: 'Worker', fill: '#EEF0FF', text: '#1A2026' },
    'store-pg': { label: 'PostgreSQL', fill: '#336791', text: '#FFFDFA' },
    'store-valkey': { label: 'Valkey', fill: '#642637', text: '#FFFDFA' },
    'store-other': { label: 'Other store', fill: '#1A2026', text: '#FFFDFA' },
  };
  const BOX_H = 34;

  const svg = d3.select('#graph');
  const zoomLayer = svg.append('g');
  const zoom = d3.zoom().scaleExtent([0.3, 3]).on('zoom', (e) => zoomLayer.attr('transform', e.transform));
  svg.call(zoom);
  svg.append('defs').append('marker')
    .attr('id', 'arrow').attr('viewBox', '0 -5 10 10').attr('refX', 10).attr('refY', 0)
    .attr('markerWidth', 7).attr('markerHeight', 7).attr('orient', 'auto')
    .append('path').attr('d', 'M0,-5L10,0L0,5').attr('fill', '#8a96a3');


  function legend() {
    const box = d3.select('#legend');
    Object.values(GROUPS).forEach((g) => {
      const s = box.append('span');
      s.append('i').style('background', g.fill);
      s.append('b').style('font-weight', 'normal').text(g.label);
    });
  }

  function showDetail(node) {
    const box = d3.select('#detail');
    box.selectAll('*').remove();
    box.append('div').attr('class', 'group').text((GROUPS[node.group] || {}).label || node.group);
    box.append('h3').text(node.label);
    box.append('p').text(node.detail || '');
  }

  // Point where the segment from the box centre towards (tx, ty) leaves the box.
  function boxEdge(n, tx, ty) {
    const dx = tx - n.x;
    const dy = ty - n.y;
    if (dx === 0 && dy === 0) return [n.x, n.y];
    const hw = n.w / 2;
    const hh = BOX_H / 2;
    const s = Math.min(hw / Math.abs(dx || 1e-9), hh / Math.abs(dy || 1e-9));
    return [n.x + dx * s, n.y + dy * s];
  }

  function render(diagram) {
    d3.select('#title').text(diagram.title);
    const desc = d3.select('#desc');
    desc.selectAll('*').remove();
    desc.append('span').text(diagram.description + ' ');
    if (diagram.doc) desc.append('a').attr('href', diagram.doc).text('Read the document');

    zoomLayer.selectAll('*').remove();

    const width = svg.node().clientWidth || 900;
    const height = svg.node().clientHeight || 600;
    const nodes = diagram.nodes.map((n) => ({ ...n, w: Math.max(90, n.label.length * 7 + 24) }));
    const links = diagram.links.map((l) => ({ ...l }));

    const link = zoomLayer.append('g').selectAll('path').data(links).join('path')
      .attr('class', (d) => `link ${d.kind}`)
      .attr('marker-end', 'url(#arrow)');
    const linkLabel = zoomLayer.append('g').selectAll('text').data(links.filter((l) => l.label)).join('text')
      .attr('class', 'link-label').attr('text-anchor', 'middle').text((d) => d.label);

    const node = zoomLayer.append('g').selectAll('g').data(nodes).join('g')
      .attr('class', 'node')
      .attr('tabindex', 0)
      .on('click', (_, d) => showDetail(d))
      .on('keydown', (e, d) => { if (e.key === 'Enter') showDetail(d); });
    node.append('title').text((d) => d.detail || d.label);
    node.append('rect')
      .attr('x', (d) => -d.w / 2).attr('y', -BOX_H / 2).attr('width', (d) => d.w).attr('height', BOX_H)
      .attr('fill', (d) => (GROUPS[d.group] || GROUPS.app).fill)
      .attr('stroke', (d) => (d.group === 'rejected' ? '#642637' : '#30176E'));
    node.append('text').attr('text-anchor', 'middle').attr('dy', '0.35em')
      .attr('fill', (d) => (GROUPS[d.group] || GROUPS.app).text).text((d) => d.label);

    // Layered layout: column = longest path from a source over non-rejected links;
    // rejected alternatives go in a row under the node they are attached to.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    links.forEach((l) => { l.source = byId.get(l.source); l.target = byId.get(l.target); });
    const flow = links.filter((l) => l.kind !== 'rejected');
    const rejectedIds = new Set(nodes.filter((n) => n.group === 'rejected').map((n) => n.id));
    nodes.forEach((n) => { n.depth = 0; });
    for (let i = 0; i < nodes.length; i += 1) {
      flow.forEach((l) => {
        if (rejectedIds.has(l.target.id)) return;
        if (l.target.depth < l.source.depth + 1 && l.target !== l.source) l.target.depth = Math.min(l.source.depth + 1, nodes.length);
      });
    }
    const main = nodes.filter((n) => !rejectedIds.has(n.id));
    const columns = d3.groups(main, (n) => n.depth).sort((a, b) => a[0] - b[0]);
    const rowH = 80;
    const tallest = Math.max(...columns.map((c) => c[1].length));
    let cx = 40;
    columns.forEach(([, col]) => {
      const colW = Math.max(...col.map((n) => n.w));
      col.forEach((n, ri) => {
        n.x = cx + colW / 2;
        n.y = 60 + (ri + (tallest - col.length) / 2) * rowH;
      });
      cx += colW + 90;
    });
    const rejected = nodes.filter((n) => rejectedIds.has(n.id));
    let rx = 40;
    rejected.forEach((n) => {
      n.x = rx + n.w / 2;
      n.y = 50 + tallest * rowH + 50;
      rx += n.w + 24;
    });
    const draw = () => {
      link.attr('d', (d) => {
        const [x1, y1] = boxEdge(d.source, d.target.x, d.target.y);
        const [x2, y2] = boxEdge(d.target, d.source.x, d.source.y);
        return `M${x1},${y1}L${x2},${y2}`;
      });
      linkLabel.attr('x', (d) => (d.source.x + d.target.x) / 2).attr('y', (d) => (d.source.y + d.target.y) / 2 - 4);
      node.attr('transform', (d) => `translate(${d.x},${d.y})`);
    };
    draw();
    node.call(d3.drag().on('drag', (e, d) => { d.x = e.x; d.y = e.y; draw(); }));
    // Fit the drawing into the view.
    const maxX = Math.max(...nodes.map((n) => n.x + n.w / 2)) + 40;
    const maxY = Math.max(...nodes.map((n) => n.y + BOX_H / 2)) + 40;
    const k = Math.max(0.6, Math.min(1.2, width / maxX, height / maxY));
    const tx = Math.max(0, (width - maxX * k) / 2);
    const ty = Math.max(0, (height - maxY * k) / 2);
    svg.call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
    d3.select('#detail').selectAll('*').remove();
    d3.select('#detail').append('p').text('Click a box to see details. Drag boxes to rearrange; scroll to zoom.');
  }

  function select(diagrams, id) {
    const diagram = diagrams.find((d) => d.id === id) || diagrams[0];
    d3.selectAll('#list button').attr('aria-current', (d) => String(d.id === diagram.id));
    render(diagram);
    if (window.location.hash !== `#${diagram.id}`) window.history.replaceState(null, '', `#${diagram.id}`);
  }

  fetch('diagrams.json')
    .then((r) => { if (!r.ok) throw new Error(`diagrams.json: HTTP ${r.status}`); return r.json(); })
    .then((data) => {
      const diagrams = data.diagrams;
      d3.select('#list').selectAll('button').data(diagrams).join('button')
        .attr('type', 'button').attr('role', 'listitem').text((d) => d.title)
        .on('click', (_, d) => select(diagrams, d.id));
      legend();
      select(diagrams, window.location.hash.slice(1));
      window.addEventListener('hashchange', () => select(diagrams, window.location.hash.slice(1)));
    })
    .catch((err) => {
      d3.select('#title').text('Could not load diagrams');
      d3.select('#error').text(`${err.message}. Serve this folder over HTTP: python3 -m http.server -d docs/design/diagrams 8000`);
    });
}());
