/**
 * The web UI page. Single file, no build step, no external assets.
 * Stored separately from the HTTP server so the logic stays readable.
 */
export const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DNS Playground — a friendly DNS control panel</title>
<style>
  :root {
    color-scheme: light;
    --bg: #fbf7f0;
    --card: #ffffff;
    --ink: #352f28;
    --muted: #8c8072;
    --line: #efe6d9;
    --teal: #0e9384;
    --teal-dark: #0b7a6e;
    --teal-soft: #e7f6f2;
    --peach: #fff0e4;
    --peach-ink: #b45309;
    --green: #15803d;
    --green-soft: #e8f6ec;
    --rose: #be123c;
    --rose-soft: #fdeef1;
    --amber: #b45309;
    --amber-soft: #fdf3e3;
    --shadow: 0 12px 32px rgba(97, 74, 42, 0.07);
    --radius: 20px;
    --radius-sm: 13px;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: ui-rounded, "SF Pro Rounded", "Segoe UI", system-ui, -apple-system, sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    min-height: 100vh;
    position: relative;
  }
  body::before {
    content: "";
    position: fixed;
    inset: 0;
    z-index: -1;
    background:
      radial-gradient(620px 340px at 8% -4%, rgba(14, 147, 132, 0.10), transparent 70%),
      radial-gradient(520px 300px at 96% 2%, rgba(246, 173, 85, 0.12), transparent 70%),
      radial-gradient(700px 420px at 55% 108%, rgba(14, 147, 132, 0.06), transparent 70%);
    pointer-events: none;
  }
  .page { max-width: 1160px; margin: 0 auto; padding: 30px 22px 46px; }

  /* header */
  .hero { display: flex; align-items: center; justify-content: space-between; gap: 18px; flex-wrap: wrap; margin-bottom: 22px; }
  .brand { display: flex; align-items: center; gap: 15px; }
  .brand-icon {
    width: 54px; height: 54px; flex: none; border-radius: 17px;
    background: linear-gradient(145deg, #17b3a1, #0b7a6e);
    display: grid; place-items: center; color: #fff;
    box-shadow: 0 8px 20px rgba(14, 147, 132, 0.28);
  }
  .brand h1 { margin: 0; font-size: 27px; letter-spacing: -0.02em; }
  .brand p { margin: 2px 0 0; color: var(--muted); font-size: 15px; }
  .status-pill {
    display: inline-flex; align-items: center; gap: 9px;
    background: var(--card); border: 1px solid var(--line); border-radius: 999px;
    padding: 9px 16px; font-size: 14px; font-weight: 550; box-shadow: var(--shadow);
  }
  .status-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--amber); box-shadow: 0 0 0 4px var(--amber-soft); }
  .status-dot.ok { background: var(--green); box-shadow: 0 0 0 4px var(--green-soft); }
  .status-dot.bad { background: var(--rose); box-shadow: 0 0 0 4px var(--rose-soft); }
  .status-pill .subtle { color: var(--muted); font-weight: 450; }

  /* stat cards */
  .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 13px; margin-bottom: 20px; }
  @media (max-width: 820px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .stat {
    background: var(--card); border: 1px solid var(--line); border-radius: var(--radius-sm);
    padding: 14px 16px; box-shadow: var(--shadow);
  }
  .stat-label { display: block; color: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; }
  .stat strong { display: block; font-size: 18px; margin-top: 3px; letter-spacing: -0.01em; word-break: break-word; }
  .stat .small { font-size: 13px; color: var(--muted); font-weight: 450; margin-top: 1px; }

  /* cards */
  .card {
    background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 22px; box-shadow: var(--shadow);
  }
  .card h2 { margin: 0 0 4px; font-size: 19px; letter-spacing: -0.01em; }
  .card .lead { margin: 0 0 16px; color: var(--muted); font-size: 14.5px; }
  .top-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 18px; align-items: start; margin-top: 18px; }
  .top-grid > * { min-width: 0; }
  @media (max-width: 900px) { .top-grid { grid-template-columns: 1fr; } }
  .records-card { margin-top: 18px; }

  /* query form */
  .ask-row { display: grid; grid-template-columns: minmax(0, 1fr) 150px 120px auto; gap: 10px; align-items: center; }
  @media (max-width: 780px) { .ask-row { grid-template-columns: 1fr 1fr; } .ask-row .grow { grid-column: 1 / -1; } }
  .field-label { display: block; font-size: 12.5px; font-weight: 650; color: var(--muted); margin: 14px 0 6px; }
  input[type="text"], input[type="search"], select {
    width: 100%; font: inherit; color: var(--ink);
    background: #fffdfa; border: 1.5px solid var(--line); border-radius: var(--radius-sm);
    padding: 12px 14px; outline: none; transition: border-color 0.15s, box-shadow 0.15s;
  }
  input[type="text"] { font-size: 16px; }
  input::placeholder { color: #b5aa9c; }
  input:focus, select:focus { border-color: var(--teal); box-shadow: 0 0 0 4px rgba(14, 147, 132, 0.12); }
  .primary {
    font: inherit; font-size: 16px; font-weight: 650; cursor: pointer;
    background: linear-gradient(180deg, #12a596, var(--teal-dark)); color: #fff;
    border: 0; border-radius: var(--radius-sm); padding: 12px 22px; white-space: nowrap;
    box-shadow: 0 6px 16px rgba(14, 147, 132, 0.25); transition: transform 0.12s, filter 0.15s;
  }
  .primary:hover { filter: brightness(1.05); }
  .primary:active { transform: translateY(1px); }
  .primary:disabled { opacity: 0.6; cursor: wait; }
  .primary:focus-visible { outline: 3px solid rgba(14, 147, 132, 0.35); outline-offset: 2px; }

  .options { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 14px; }
  .option { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; color: var(--ink); cursor: pointer; user-select: none; }
  .option input { width: 17px; height: 17px; accent-color: var(--teal); cursor: pointer; }
  .option .hint { color: var(--muted); font-size: 12.5px; }

  .presets-label { margin: 20px 0 9px; color: var(--muted); font-size: 13px; font-weight: 600; }
  .presets { display: flex; flex-wrap: wrap; gap: 8px; }
  .preset {
    font: inherit; font-size: 13.5px; cursor: pointer; color: var(--ink);
    background: #fffdfa; border: 1.5px solid var(--line); border-radius: 999px;
    padding: 7px 13px; transition: border-color 0.15s, background 0.15s, transform 0.12s;
  }
  .preset:hover { border-color: var(--teal); background: var(--teal-soft); }
  .preset:active { transform: translateY(1px); }
  .preset strong { font-weight: 650; }
  .preset .type {
    display: inline-block; margin-left: 7px; padding: 1px 7px; border-radius: 999px;
    background: var(--peach); color: var(--peach-ink); font-size: 11.5px; font-weight: 700;
  }

  .notice { margin-top: 14px; border-radius: var(--radius-sm); padding: 12px 14px; font-size: 14px; display: none; }
  .notice.error { display: none; background: var(--rose-soft); border: 1px solid #f6cbd4; color: #8f1734; }
  .notice.show { display: block; }

  /* results */
  .empty { color: var(--muted); padding: 14px 2px; font-size: 14.5px; }
  .result-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .result-title { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
  .result-question { margin: 3px 0 0; color: var(--muted); font-size: 13.5px; }
  .badge {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12.5px; font-weight: 700; border-radius: 999px; padding: 5px 11px;
    background: var(--green-soft); color: var(--green);
  }
  .badge.warn { background: var(--amber-soft); color: var(--amber); }
  .badge.bad { background: var(--rose-soft); color: var(--rose); }
  .badge .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

  .record-block { margin-top: 18px; }
  .record-block h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 7px; font-size: 13.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
  .count { background: var(--teal-soft); color: var(--teal-dark); border-radius: 999px; padding: 1px 8px; font-size: 11.5px; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; table-layout: fixed; }
  th { text-align: left; color: var(--muted); font-size: 11.5px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; padding: 6px 8px; border-bottom: 1.5px solid var(--line); }
  th:nth-child(1), td:nth-child(1) { width: 36%; }
  th:nth-child(2), td:nth-child(2) { width: 13%; }
  th:nth-child(3), td:nth-child(3) { width: 8%; white-space: nowrap; }
  th:nth-child(4), td:nth-child(4) { width: 43%; }
  td { padding: 8px; border-bottom: 1px solid #f6efe5; vertical-align: top; word-break: break-word; }
  tr:last-child td { border-bottom: 0; }
  .mono { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 12.8px; }
  .muted { color: var(--muted); }
  .type-chip {
    display: inline-block; padding: 2px 8px; border-radius: 8px; white-space: nowrap;
    background: var(--teal-soft); color: var(--teal-dark); font-size: 11.5px; font-weight: 700;
  }

  details.details { margin-top: 16px; border-top: 1.5px dashed var(--line); padding-top: 12px; }
  details.details summary { cursor: pointer; color: var(--muted); font-size: 13.5px; font-weight: 600; }
  details.details summary:hover { color: var(--teal-dark); }
  .flags { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 10px; }
  .flag { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: #faf5ec; border: 1px solid var(--line); color: var(--muted); }
  .flag.on { background: var(--teal-soft); border-color: #bfe8e1; color: var(--teal-dark); font-weight: 600; }

  /* history */
  .history { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .history-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; padding: 9px 2px; border-bottom: 1px solid #f6efe5; font-size: 13.5px; }
  .history-row:last-child { border-bottom: 0; }
  .history-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .history-name .type-chip { margin-left: 6px; }
  .history-outcome { flex: none; white-space: nowrap; font-size: 12.5px; font-weight: 650; }
  .history-outcome.good { color: var(--green); }
  .history-outcome.none { color: var(--amber); }
  .history-outcome.bad { color: var(--rose); }

  /* zone browser */
  .search-row { display: flex; gap: 10px; align-items: center; margin-bottom: 12px; }
  .search-row input { flex: 1; }
  .record-count { color: var(--muted); font-size: 12.5px; white-space: nowrap; margin-bottom: 12px; }
  .table-scroll { overflow-x: auto; margin: 0 -4px; padding: 0 4px; }

  footer { text-align: center; color: var(--muted); font-size: 13px; margin-top: 30px; }
  footer .heart { color: #e11d48; }
  footer code { background: #f4ede2; border: 1px solid var(--line); border-radius: 6px; padding: 1px 6px; font-size: 12px; }
  a { color: var(--teal-dark); }
</style>
</head>
<body>
<div class="page">
  <header class="hero">
    <div class="brand">
      <div class="brand-icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <circle cx="12" cy="12" r="9"></circle>
          <path d="M3 12h18M12 3c2.6 2.4 4 5.6 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.6-4-9s1.4-6.6 4-9z"></path>
        </svg>
      </div>
      <div>
        <h1>DNS Playground</h1>
        <p>A friendly window into the hand-written DNS server.</p>
      </div>
    </div>
    <div class="status-pill"><span class="status-dot" id="status-dot"></span><span id="status-text">Waking up…</span></div>
  </header>

  <div class="stats">
    <div class="stat"><span class="stat-label">Listening on</span><strong class="mono" id="st-endpoint">…</strong><span class="small">UDP and TCP</span></div>
    <div class="stat"><span class="stat-label">Zones</span><strong id="st-zones">…</strong><span class="small" id="st-zone-names">—</span></div>
    <div class="stat"><span class="stat-label">Records</span><strong id="st-records">…</strong><span class="small">ready to answer</span></div>
    <div class="stat"><span class="stat-label">Uptime</span><strong id="st-uptime">just started</strong><span class="small">and counting</span></div>
  </div>

  <main>
    <section class="card">
      <h2>Ask a name</h2>
      <p class="lead">Type any domain and pick a record type. We'll send a real DNS query to the server and show you exactly what comes back.</p>
      <div class="ask-row">
        <div class="grow">
          <label class="field-label" for="q-name">Domain name</label>
          <input type="text" id="q-name" spellcheck="false" autocomplete="off" placeholder="e.g. www.example.test">
        </div>
        <div>
          <label class="field-label" for="q-type">Record type</label>
          <select id="q-type">
            <option>A</option><option>AAAA</option><option>CNAME</option><option>NS</option>
            <option>MX</option><option>TXT</option><option>SOA</option><option>SRV</option><option>ANY</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="q-transport">Transport</label>
          <select id="q-transport"><option value="udp">UDP</option><option value="tcp">TCP</option></select>
        </div>
        <div>
          <label class="field-label">&nbsp;</label>
          <button type="button" class="primary" id="q-btn">Look it up</button>
        </div>
      </div>
      <div class="options">
        <label class="option"><input type="checkbox" id="q-edns" checked> <span>Ask with EDNS</span> <span class="hint">(modern, optional)</span></label>
        <label class="option"><input type="checkbox" id="q-rd" checked> <span>Ask for recursion</span> <span class="hint">(a polite request)</span></label>
      </div>
      <div class="presets-label" id="presets-label" hidden>Or try a ready-made query</div>
      <div class="presets" id="presets"></div>
      <div class="notice error" id="q-error" role="alert"></div>
    </section>

    <div class="top-grid">
      <section class="card">
        <h2>Answer</h2>
        <div id="result" aria-live="polite"><div class="empty">Your answer will show up here.</div></div>
      </section>

      <section class="card">
        <h2>Recent lookups</h2>
        <div class="history" id="history"><div class="empty">Nothing yet — your first lookup will appear here.</div></div>
      </section>
    </div>

    <section class="card records-card">
      <h2>Records in this zone</h2>
      <div class="search-row">
        <input type="search" id="rec-search" placeholder="Search by name or type…" autocomplete="off" aria-label="Filter records">
      </div>
      <div class="record-count" id="record-count"></div>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Name</th><th>Type</th><th>TTL</th><th>Data</th></tr></thead>
          <tbody id="records-body"><tr><td colspan="4" class="muted">Loading the zone…</td></tr></tbody>
        </table>
      </div>
    </section>
  </main>

  <footer>Built by hand in TypeScript, without a DNS library. DNS on <code id="foot-port">1053</code> · this page on <code id="foot-ui-port">1054</code> · made with <span class="heart">&#9829;</span></footer>
</div>

<script nonce="__CSP_NONCE__">
  var allRecords = [];
  var startedAt = Date.now();

  function esc(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function rrText(r) {
    if (r.type === 'MX') return r.data.preference + ' ' + r.data.exchange;
    if (r.type === 'SOA') return r.data.mname + ' · serial ' + r.data.serial;
    if (r.type === 'TXT') return r.data.strings.join(' ');
    if (r.type === 'SRV') return r.data.priority + ' ' + r.data.weight + ' ' + r.data.port + ' ' + r.data.target;
    if (r.data && r.data.address) return r.data.address;
    if (r.data && r.data.target) return r.data.target;
    return JSON.stringify(r.data);
  }

  function friendlyOutcome(rcode, answerCount) {
    if (rcode === 'NOERROR' && answerCount > 0) return { title: 'Found it', tone: 'good', color: 'green' };
    if (rcode === 'NOERROR') return { title: 'No records of that type', tone: 'none', color: 'warn' };
    if (rcode === 'NXDOMAIN') return { title: 'That name does not exist', tone: 'none', color: 'warn' };
    if (rcode === 'REFUSED') return { title: 'Outside the served zones', tone: 'none', color: 'warn' };
    if (rcode === 'SERVFAIL') return { title: 'The server hit a snag', tone: 'bad', color: 'bad' };
    return { title: rcode, tone: 'bad', color: 'bad' };
  }

  function friendlyMessage(data) {
    var count = data.answers.length;
    if (data.rcode === 'NOERROR' && count > 0) {
      return 'Here is what the server knows. ' + (count === 1 ? 'One record' : count + ' records') + ' came back.';
    }
    if (data.rcode === 'NOERROR') return 'The name exists in the zone, but it has no record of the type you asked for. That is a NODATA answer.';
    if (data.rcode === 'NXDOMAIN') return 'The server checked its zones and could not find that name anywhere. That is a proper NXDOMAIN answer.';
    if (data.rcode === 'REFUSED') return 'That name is not in any zone this server is responsible for, so it politely declined to answer.';
    if (data.rcode === 'SERVFAIL') return 'Something went wrong while resolving that name. The server stayed up and is still listening.';
    if (data.rcode === 'FORMERR') return 'The server could not read the question in the packet.';
    if (data.rcode === 'NOTIMP') return 'The server does not implement that kind of request.';
    return 'The server answered with ' + data.rcode + '.';
  }

  function sectionTable(title, rows) {
    if (!rows || rows.length === 0) return '';
    var html = '<div class="record-block"><h3>' + esc(title) + ' <span class="count">' + rows.length + '</span></h3>' +
      '<table><thead><tr><th>Name</th><th>Type</th><th>TTL</th><th>Data</th></tr></thead><tbody>';
    rows.forEach(function(r) {
      html += '<tr><td class="mono">' + esc(r.name) + '</td><td><span class="type-chip">' + esc(r.type) + '</span></td><td class="mono">' + esc(r.ttl === null ? '—' : r.ttl) + '</td><td class="mono">' + esc(r.data) + '</td></tr>';
    });
    return html + '</tbody></table></div>';
  }

  function renderResult(data) {
    var outcome = friendlyOutcome(data.rcode, data.answers.length);
    var question = data.questions && data.questions[0] ? data.questions[0].name : '';
    var type = data.questions && data.questions[0] ? data.questions[0].type : '';
    var flags = [['Authoritative', data.flags.aa], ['Truncated', data.flags.tc], ['Recursion requested', data.flags.rd], ['Recursion available', data.flags.ra]]
      .map(function(x) { return '<span class="flag ' + (x[1] ? 'on' : '') + '">' + esc(x[0]) + ': ' + (x[1] ? 'yes' : 'no') + '</span>'; })
      .join('');

    document.getElementById('result').innerHTML =
      '<div class="result-head">' +
        '<div><h3 class="result-title">' + esc(outcome.title) + '</h3>' +
        '<p class="result-question mono">' + esc(question) + ' · ' + esc(type) + ' · ' + esc(data.size) + ' bytes</p></div>' +
        '<span class="badge ' + outcome.color + '"><span class="dot"></span>' + esc(data.rcode) + '</span>' +
      '</div>' +
      '<p class="lead" style="margin-top:10px;margin-bottom:0">' + esc(friendlyMessage(data)) + '</p>' +
      sectionTable('Answers', data.answers) +
      sectionTable('Authority records', data.authorities) +
      sectionTable('Extra records', data.additionals) +
      '<details class="details"><summary>Response details</summary><div class="flags">' + flags + '</div>' +
      '<p class="muted" style="font-size:12.5px;margin:10px 0 0">Message ID ' + esc(data.id) + ' · opcode ' + esc(data.flags.opcode) + ' · ' + esc(data.size) + ' bytes on the wire</p></details>';
  }

  function renderHistory(items) {
    var el = document.getElementById('history');
    if (!items.length) {
      el.innerHTML = '<div class="empty">Nothing yet — your first lookup will appear here.</div>';
      return;
    }
    el.innerHTML = items.map(function(h) {
      var outcome = friendlyOutcome(h.rcode, h.answers);
      var label = h.rcode === 'NOERROR' ? (h.answers > 0 ? h.answers + ' found' : 'no records') : (h.rcode === 'NXDOMAIN' ? 'not found' : h.rcode.toLowerCase());
      return '<div class="history-row"><span class="history-name mono">' + esc(h.name) + '<span class="type-chip">' + esc(h.type) + '</span></span>' +
        '<span class="history-outcome ' + outcome.tone + '">' + esc(label) + '</span></div>';
    }).join('');
  }

  function renderRecords(filter) {
    var query = (filter || '').toLowerCase();
    var rows = allRecords.filter(function(r) {
      return !query || r.name.toLowerCase().indexOf(query) !== -1 || r.type.toLowerCase().indexOf(query) !== -1;
    });
    document.getElementById('record-count').textContent = rows.length + ' of ' + allRecords.length + ' records';
    var body = document.getElementById('records-body');
    if (rows.length === 0) {
      body.innerHTML = '<tr><td colspan="4" class="muted">No records match that search. Try a different name or type.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(function(r) {
      return '<tr><td class="mono">' + esc(r.name) + '</td><td><span class="type-chip">' + esc(r.type) + '</span></td><td class="mono">' + esc(r.ttl) + '</td><td class="mono">' + esc(rrText(r)) + '</td></tr>';
    }).join('');
  }

  function usePreset(record) {
    document.getElementById('q-name').value = record.name;
    document.getElementById('q-type').value = record.type;
  }

  function renderPresets(records) {
    var presets = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SOA', 'SRV', 'NS'].map(function(type) {
      var candidates = records.filter(function(record) { return record.type === type; });
      return candidates.find(function(record) { return record.name.indexOf('www.') === 0; }) || candidates[0];
    }).filter(Boolean);
    var presetsEl = document.getElementById('presets');
    presetsEl.replaceChildren();
    document.getElementById('presets-label').hidden = presets.length === 0;
    presets.forEach(function(record) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'preset';
      button.innerHTML = '<strong>' + esc(record.name) + '</strong><span class="type">' + esc(record.type) + '</span>';
      button.addEventListener('click', function() {
        usePreset(record);
        runQuery();
      });
      presetsEl.appendChild(button);
    });
    return presets[0];
  }

  async function loadHistory() {
    try {
      var response = await fetch('/api/history');
      renderHistory(await response.json());
    } catch (error) {
      /* history is a nice-to-have */
    }
  }

  async function runQuery() {
    var button = document.getElementById('q-btn');
    var errorBox = document.getElementById('q-error');
    errorBox.classList.remove('show');
    button.disabled = true;
    button.textContent = 'Looking…';
    try {
      var response = await fetch('/api/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('q-name').value,
          type: document.getElementById('q-type').value,
          transport: document.getElementById('q-transport').value,
          edns: document.getElementById('q-edns').checked,
          rd: document.getElementById('q-rd').checked
        })
      });
      var data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The query did not go through.');
      renderResult(data);
      loadHistory();
    } catch (error) {
      errorBox.textContent = 'Sorry, that did not work: ' + error.message;
      errorBox.classList.add('show');
    } finally {
      button.disabled = false;
      button.textContent = 'Look it up';
    }
  }

  document.getElementById('q-btn').addEventListener('click', runQuery);
  document.getElementById('q-name').addEventListener('keydown', function(event) {
    if (event.key === 'Enter') runQuery();
  });
  document.getElementById('rec-search').addEventListener('input', function(event) {
    renderRecords(event.target.value);
  });

  async function loadAll() {
    try {
      var response = await fetch('/api/status');
      var status = await response.json();
      var dot = document.getElementById('status-dot');
      dot.classList.add('ok');
      document.getElementById('status-text').innerHTML = 'All good <span class="subtle">· ' + esc(status.status) + '</span>';
      document.getElementById('st-endpoint').textContent = status.dnsAddress + ':' + status.dnsPort;
      document.getElementById('st-zones').textContent = status.zoneCount;
      document.getElementById('st-zone-names').textContent = status.zones.join(', ');
      document.getElementById('st-records').textContent = status.recordCount;
      document.getElementById('foot-port').textContent = status.dnsPort;
      document.getElementById('foot-ui-port').textContent = status.uiPort;
      startedAt = Date.now() - status.uptimeSeconds * 1000;

      var zones = await (await fetch('/api/zones')).json();
      allRecords = [];
      zones.forEach(function(zone) {
        zone.records.forEach(function(record) { allRecords.push(record); });
      });
      renderRecords('');
      loadHistory();
      var firstPreset = renderPresets(allRecords);
      var formName = document.getElementById('q-name');
      if (!formName.value && firstPreset) usePreset(firstPreset);
      if (formName.value) runQuery();
    } catch (error) {
      document.getElementById('status-dot').classList.add('bad');
      document.getElementById('status-text').textContent = 'Cannot reach the server';
    }
  }

  setInterval(function() {
    var seconds = Math.floor((Date.now() - startedAt) / 1000);
    var text = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
    document.getElementById('st-uptime').textContent = text;
  }, 1000);

  loadAll();
</script>
</body>
</html>`;
