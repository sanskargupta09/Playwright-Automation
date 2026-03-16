/**
 * Central Report Server
 *
 * Runs on the master machine.
 * Receives reports from all team members and serves an aggregated dashboard.
 *
 * Start: node server/index.js
 * Dashboard: http://localhost:4000
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = 4000;

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}
const DATA_DIR = path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ── Helpers ──────────────────────────────────────────────────────────────────

function loadAllReports() {
  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json'));
  const reports = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(DATA_DIR, file), 'utf-8');
      reports.push(JSON.parse(raw));
    } catch (_) {}
  }
  // Sort newest first
  return reports.sort((a, b) => b.timestamp - a.timestamp);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

// ── Dashboard HTML ────────────────────────────────────────────────────────────

function buildDashboard() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Restroworks — Master Report Dashboard</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet"/>
<style>
*{box-sizing:border-box;margin:0;padding:0;}
body{background:#000000;color:#d4d4d8;font-family:'Inter',sans-serif;padding:0;min-height:100vh;position:relative;}
body::before{content:'';position:fixed;top:0;left:0;right:0;bottom:0;background:radial-gradient(ellipse at 20% 0%,rgba(99,102,241,0.04) 0%,transparent 50%),radial-gradient(ellipse at 80% 100%,rgba(139,92,246,0.03) 0%,transparent 50%);pointer-events:none;z-index:0;}
.page-wrap{position:relative;z-index:1;padding:0 28px 28px;}
/* Header banner */
.header-banner{background:linear-gradient(135deg,#09090b 0%,#0c0c10 50%,#09090b 100%);border-bottom:1px solid rgba(63,63,70,0.4);padding:28px 32px 22px;margin:0 -28px 28px;position:relative;overflow:hidden;}
.header-banner::before{content:'';position:absolute;top:-50%;left:-10%;width:120%;height:200%;background:radial-gradient(ellipse at 30% 50%,rgba(99,102,241,0.05) 0%,transparent 60%);pointer-events:none;}
.header-banner::after{content:'';position:absolute;bottom:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(99,102,241,0.3),rgba(139,92,246,0.2),transparent);}
h1{font-size:24px;font-weight:700;color:#fafafa;margin-bottom:4px;position:relative;display:inline-block;}
h1 .gradient-text{background:linear-gradient(135deg,#a78bfa,#818cf8,#6366f1);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text;}
.subtitle{font-size:12px;color:#71717a;margin-bottom:0;position:relative;}
.live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#22c55e;margin-right:6px;animation:pulse 2s infinite;box-shadow:0 0 8px rgba(34,197,94,0.5);}
@keyframes pulse{0%,100%{opacity:1;box-shadow:0 0 8px rgba(34,197,94,0.5);}50%{opacity:0.4;box-shadow:0 0 2px rgba(34,197,94,0.2);}}
/* Restroworks logo */
.rw-logo{display:flex;align-items:center;gap:10px;position:absolute;top:16px;left:24px;z-index:10;}
.rw-logo img{height:40px;filter:drop-shadow(0 0 12px rgba(99,102,241,0.3));}
.rw-logo-text{font-family:Georgia,'Times New Roman',serif;font-size:28px;font-weight:700;color:#fff;letter-spacing:-1px;}
/* Summary cards */
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:28px;}
.card{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:16px;padding:20px;text-align:center;position:relative;overflow:hidden;transition:transform 0.25s,border-color 0.25s,box-shadow 0.25s;}
.card::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,#6366f1,#a78bfa);opacity:0;transition:opacity 0.25s;}
.card:hover{transform:translateY(-4px);border-color:rgba(99,102,241,0.4);box-shadow:0 8px 32px rgba(99,102,241,0.08);}
.card:hover::before{opacity:1;}
.card .value{font-size:28px;font-weight:700;font-family:'JetBrains Mono',monospace;color:#a78bfa;text-shadow:0 0 20px rgba(167,139,250,0.2);}
.card .label{font-size:10px;color:#52525b;text-transform:uppercase;letter-spacing:1.4px;margin-top:6px;font-weight:600;}
.card.green .value{color:#22c55e;text-shadow:0 0 20px rgba(34,197,94,0.2);} .card.red .value{color:#ef4444;text-shadow:0 0 20px rgba(239,68,68,0.2);} .card.yellow .value{color:#eab308;text-shadow:0 0 20px rgba(234,179,8,0.2);}
/* Section */
.section-title{font-size:11px;font-weight:700;color:#a1a1aa;text-transform:uppercase;letter-spacing:1.2px;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid transparent;background-image:linear-gradient(#000,#000),linear-gradient(90deg,rgba(99,102,241,0.3),rgba(139,92,246,0.15),transparent);background-origin:border-box;background-clip:padding-box,border-box;display:flex;align-items:center;gap:8px;}
/* Machine cards */
.machine-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:28px;}
.machine-card{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:16px;padding:20px;cursor:pointer;transition:all 0.3s cubic-bezier(0.4,0,0.2,1);position:relative;overflow:hidden;}
.machine-card::after{content:'';position:absolute;top:0;left:0;right:0;height:3px;border-radius:16px 16px 0 0;opacity:0.7;transition:opacity 0.3s;}
.machine-card:hover{transform:translateY(-4px);box-shadow:0 12px 40px rgba(0,0,0,0.6);}
.machine-card.healthy{border-color:rgba(34,197,94,0.25);} .machine-card.healthy::after{background:linear-gradient(90deg,#22c55e,#10b981);} .machine-card.healthy:hover{border-color:rgba(34,197,94,0.5);box-shadow:0 12px 40px rgba(34,197,94,0.08);}
.machine-card.warning{border-color:rgba(234,179,8,0.25);} .machine-card.warning::after{background:linear-gradient(90deg,#eab308,#f59e0b);} .machine-card.warning:hover{border-color:rgba(234,179,8,0.5);box-shadow:0 12px 40px rgba(234,179,8,0.08);}
.machine-card.danger{border-color:rgba(239,68,68,0.25);} .machine-card.danger::after{background:linear-gradient(90deg,#ef4444,#dc2626);} .machine-card.danger:hover{border-color:rgba(239,68,68,0.5);box-shadow:0 12px 40px rgba(239,68,68,0.08);}
.machine-name{font-size:14px;font-weight:700;color:#fafafa;margin-bottom:3px;}
.machine-meta{font-size:11px;color:#52525b;margin-bottom:12px;}
.machine-score{font-size:36px;font-weight:700;font-family:'JetBrains Mono',monospace;}
.machine-stats{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:12px;}
.mstat{background:#111113;border:1px solid #1a1a1e;border-radius:10px;padding:10px;text-align:center;transition:border-color 0.2s;}
.mstat:hover{border-color:rgba(99,102,241,0.3);}
.mstat-val{font-size:13px;font-weight:700;font-family:'JetBrains Mono',monospace;color:#d4d4d8;}
.mstat-lbl{font-size:9px;color:#52525b;text-transform:uppercase;letter-spacing:0.8px;margin-top:2px;}
/* Table */
.table-wrapper{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:16px;overflow:hidden;margin-bottom:28px;box-shadow:0 4px 24px rgba(0,0,0,0.3);}
table{width:100%;border-collapse:collapse;font-size:12px;}
th{background:#070708;color:#71717a;font-size:10px;text-transform:uppercase;letter-spacing:0.8px;padding:12px 12px;text-align:left;border-bottom:2px solid #1a1a1e;white-space:nowrap;}
td{padding:11px 12px;border-bottom:1px solid #111113;color:#a1a1aa;vertical-align:middle;transition:background 0.15s;white-space:nowrap;}
tbody tr{cursor:pointer;transition:background 0.15s;}
tbody tr:hover td{background:rgba(99,102,241,0.06);}
tbody tr.active-row td{background:rgba(99,102,241,0.1);box-shadow:inset 3px 0 0 #6366f1;}
tbody tr:nth-child(even) td{background:#050506;}
tbody tr:nth-child(even):hover td{background:rgba(99,102,241,0.06);}
/* Badges */
.badge{display:inline-block;padding:2px 9px;border-radius:6px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;}
.badge-green{background:rgba(34,197,94,0.1);color:#22c55e;border:1px solid rgba(34,197,94,0.25);}
.badge-red{background:rgba(239,68,68,0.1);color:#ef4444;border:1px solid rgba(239,68,68,0.25);}
.badge-yellow{background:rgba(234,179,8,0.1);color:#eab308;border:1px solid rgba(234,179,8,0.25);}
.method-badge{display:inline-block;padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;}
.m-get{background:rgba(99,102,241,0.1);color:#818cf8;border:1px solid rgba(99,102,241,0.2);}
.m-post{background:rgba(34,197,94,0.1);color:#22c55e;border:1px solid rgba(34,197,94,0.2);}
.m-put{background:rgba(234,179,8,0.1);color:#eab308;border:1px solid rgba(234,179,8,0.2);}
.m-delete{background:rgba(239,68,68,0.1);color:#ef4444;border:1px solid rgba(239,68,68,0.2);}
.m-patch{background:rgba(168,85,247,0.1);color:#a855f7;border:1px solid rgba(168,85,247,0.2);}
.s-2xx{background:rgba(34,197,94,0.1);color:#22c55e;border:1px solid rgba(34,197,94,0.2);}
.s-4xx{background:rgba(234,179,8,0.1);color:#eab308;border:1px solid rgba(234,179,8,0.2);}
.s-5xx{background:rgba(239,68,68,0.1);color:#ef4444;border:1px solid rgba(239,68,68,0.2);}
/* Refresh bar */
.refresh-bar{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:12px;padding:12px 18px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#71717a;gap:10px;flex-wrap:wrap;}
.refresh-bar button{background:rgba(99,102,241,0.1);border:1px solid rgba(99,102,241,0.3);color:#818cf8;border-radius:8px;padding:6px 16px;cursor:pointer;font-size:11px;font-weight:600;font-family:'Inter',sans-serif;transition:all 0.2s;}
.refresh-bar button:hover{background:rgba(99,102,241,0.2);box-shadow:0 0 16px rgba(99,102,241,0.1);transform:translateY(-1px);}
.countdown{font-family:'JetBrains Mono',monospace;color:#818cf8;font-size:11px;background:rgba(99,102,241,0.08);border:1px solid rgba(99,102,241,0.2);border-radius:8px;padding:4px 12px;}
.badge-new{display:inline-block;padding:1px 7px;border-radius:5px;font-size:9px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);animation:newpulse 1.5s ease-in-out 3;margin-left:6px;vertical-align:middle;}
@keyframes newpulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:0.6;transform:scale(1.1);}}
@keyframes flashbg{0%{background:rgba(99,102,241,0.06);}100%{background:transparent;}}
.flash{animation:flashbg 0.8s ease-out;}
.search-box{background:#111113;border:1px solid #27272a;border-radius:8px;color:#d4d4d8;font-size:12px;padding:5px 12px;font-family:'Inter',sans-serif;outline:none;width:200px;}
.search-box:focus{border-color:#6366f1;}
/* Drawer overlay */
.overlay{position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(6px);z-index:100;opacity:0;pointer-events:none;transition:opacity 0.25s;}
.overlay.open{opacity:1;pointer-events:all;}
/* Drawer */
.drawer{position:fixed;top:0;right:0;height:100vh;width:700px;max-width:96vw;background:#09090b;border-left:1px solid #1a1a1e;z-index:101;transform:translateX(100%);transition:transform 0.3s cubic-bezier(0.4,0,0.2,1);display:flex;flex-direction:column;box-shadow:-12px 0 60px rgba(0,0,0,0.8);}
.drawer.open{transform:translateX(0);}
.drawer-header{padding:22px 24px 0;border-bottom:none;flex-shrink:0;position:relative;}
.drawer-header::after{content:'';position:absolute;bottom:0;left:24px;right:24px;height:1px;background:linear-gradient(90deg,rgba(99,102,241,0.3),rgba(139,92,246,0.15),transparent);}
.drawer-title{font-size:17px;font-weight:700;color:#fafafa;margin-bottom:2px;}
.drawer-sub{font-size:11px;color:#52525b;margin-bottom:14px;}
.drawer-close{position:absolute;top:18px;right:18px;background:#111113;border:1px solid #27272a;color:#71717a;border-radius:10px;width:34px;height:34px;cursor:pointer;font-size:18px;display:flex;align-items:center;justify-content:center;line-height:1;transition:all 0.2s;}
.drawer-close:hover{color:#fafafa;border-color:#6366f1;background:rgba(99,102,241,0.1);}
/* Drawer tabs */
.dtabs{display:flex;gap:2px;padding:0 24px;margin-bottom:0;flex-shrink:0;margin-top:4px;flex-wrap:wrap;}
.dtab{padding:10px 18px;background:transparent;border:none;border-bottom:2px solid transparent;color:#52525b;cursor:pointer;font-size:12px;font-weight:600;font-family:'Inter',sans-serif;transition:all 0.2s;white-space:nowrap;border-radius:8px 8px 0 0;}
.dtab:hover{color:#a1a1aa;background:rgba(99,102,241,0.04);}
.dtab.active{color:#818cf8;border-bottom-color:#6366f1;background:rgba(99,102,241,0.06);}
/* Drawer body */
.drawer-body{flex:1;overflow-y:auto;padding:22px 24px;}
.drawer-body::-webkit-scrollbar{width:6px;}
.drawer-body::-webkit-scrollbar-track{background:transparent;}
.drawer-body::-webkit-scrollbar-thumb{background:rgba(99,102,241,0.2);border-radius:3px;}
.drawer-body::-webkit-scrollbar-thumb:hover{background:rgba(99,102,241,0.35);}
/* Drawer content */
.d-section{margin-bottom:20px;}
.d-section-title{font-size:11px;font-weight:700;color:#71717a;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px;}
.d-metric-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px;}
.d-metric{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:12px;padding:16px;text-align:center;position:relative;overflow:hidden;transition:border-color 0.2s,transform 0.2s;}
.d-metric:hover{border-color:rgba(99,102,241,0.3);transform:translateY(-2px);}
.d-metric::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,#6366f1,#a78bfa);opacity:0.4;}
.d-metric-val{font-size:22px;font-weight:700;font-family:'JetBrains Mono',monospace;color:#e4e4e7;}
.d-metric-lbl{font-size:9px;color:#52525b;text-transform:uppercase;letter-spacing:1px;margin-top:4px;font-weight:600;}
.d-table{width:100%;border-collapse:collapse;font-size:11px;}
.d-table th{background:#070708;color:#52525b;font-size:9px;text-transform:uppercase;padding:8px 10px;text-align:left;border-bottom:1px solid #1a1a1e;}
.d-table td{padding:8px 10px;border-bottom:1px solid #111113;color:#a1a1aa;vertical-align:middle;}
.d-table tr:last-child td{border-bottom:none;}
.d-table tbody tr:hover td{background:rgba(99,102,241,0.05);}
.fail-card{background:rgba(239,68,68,0.03);border:1px solid rgba(239,68,68,0.15);border-radius:12px;margin-bottom:10px;overflow:hidden;transition:border-color 0.2s,box-shadow 0.2s;}
.fail-card:hover{border-color:rgba(239,68,68,0.3);box-shadow:0 4px 16px rgba(239,68,68,0.04);}
.fail-card-header{padding:12px 16px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:10px;transition:background 0.15s;}
.fail-card-header:hover{background:rgba(239,68,68,0.04);}
.fail-card-body{display:none;padding:12px 16px;border-top:1px solid rgba(239,68,68,0.1);animation:slideUp 0.2s ease-out;}
.fail-card-body.open{display:block;}
.payload-box{background:#070708;border:1px solid #1a1a1e;border-radius:8px;padding:10px;font-family:'JetBrains Mono',monospace;font-size:10px;color:#818cf8;white-space:pre-wrap;word-break:break-all;max-height:120px;overflow-y:auto;margin-top:6px;}
.payload-lbl{font-size:9px;color:#3f3f46;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:4px;}
.alert-green{background:rgba(34,197,94,0.05);border:1px solid rgba(34,197,94,0.2);border-radius:10px;padding:14px 18px;color:#22c55e;font-size:12px;}
.alert-red{background:rgba(239,68,68,0.05);border:1px solid rgba(239,68,68,0.2);border-radius:10px;padding:14px 18px;color:#fca5a5;font-size:12px;}
.err-item{background:rgba(234,179,8,0.03);border:1px solid rgba(234,179,8,0.15);border-radius:10px;padding:12px 16px;margin-bottom:8px;font-size:11px;border-left:3px solid rgba(234,179,8,0.4);transition:border-color 0.2s;}
.err-item:hover{border-color:rgba(234,179,8,0.3);}
.err-msg{color:#fde68a;font-family:'JetBrains Mono',monospace;margin-bottom:4px;}
.err-step{color:#52525b;font-size:10px;}
.net-item{background:rgba(239,68,68,0.03);border:1px solid rgba(239,68,68,0.15);border-radius:10px;padding:12px 16px;margin-bottom:8px;font-size:11px;border-left:3px solid rgba(239,68,68,0.4);transition:border-color 0.2s;}
.net-item:hover{border-color:rgba(239,68,68,0.3);}
.health-ring-wrap{display:flex;align-items:center;gap:20px;background:#0a0a0a;border:1px solid #1a1a1e;border-radius:14px;padding:20px;margin-bottom:18px;}
.mono{font-family:'JetBrains Mono',monospace;}
.no-data{text-align:center;padding:40px;color:#3f3f46;font-size:13px;}
/* Fleet trend strip */
.fleet-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px;}
.fleet-tile{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:14px;padding:16px 18px;position:relative;overflow:hidden;transition:transform 0.2s,border-color 0.2s;}
.fleet-tile:hover{transform:translateY(-2px);border-color:rgba(99,102,241,0.25);}
.fleet-tile-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px;}
.fleet-tile-val{font-size:24px;font-weight:800;font-family:'JetBrains Mono',monospace;line-height:1;}
.fleet-tile-delta{font-size:10px;font-family:'JetBrains Mono',monospace;font-weight:600;padding:2px 7px;border-radius:6px;white-space:nowrap;}
.fleet-tile-lbl{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1.2px;color:#52525b;margin-bottom:8px;}
.fleet-tile-bars{display:flex;align-items:flex-end;gap:2px;height:32px;}
.fleet-tile-bar{flex:1;border-radius:2px 2px 0 0;min-width:0;transition:height 0.4s ease-out;}
.fleet-tile-range{display:flex;justify-content:space-between;margin-top:4px;font-size:8px;font-family:'JetBrains Mono',monospace;color:#3f3f46;}
/* Drawer chart panel (for per-machine trends) */
.chart-panel{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:14px;padding:16px 18px 12px;min-height:auto;transition:transform 0.25s,border-color 0.25s;}
.chart-panel:hover{transform:translateY(-2px);border-color:rgba(99,102,241,0.3);}
.chart-title{font-size:11px;font-weight:700;color:#71717a;text-transform:uppercase;letter-spacing:1px;margin-bottom:12px;}
/* Diff grid */
.diff-grid-row{display:grid;grid-template-columns:140px 80px 80px 1fr;gap:8px;padding:6px 0;border-bottom:1px solid #111113;font-size:11px;}
.diff-grid-header{font-size:9px;color:#52525b;text-transform:uppercase;letter-spacing:0.8px;font-weight:700;border-bottom:2px solid #1a1a1e;padding-bottom:8px;}
/* Waterfall bars */
.wf-row{display:grid;grid-template-columns:180px 1fr 80px 50px 50px 30px;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #111113;}
.wf-header{font-size:9px;color:#52525b;text-transform:uppercase;letter-spacing:0.8px;font-weight:700;border-bottom:2px solid #1a1a1e;padding-bottom:8px;}
.wf-bar-bg{background:#111113;border-radius:4px;height:18px;overflow:hidden;}
.wf-bar-fill{height:100%;border-radius:4px;opacity:0.85;transition:width 0.5s;}
/* Storage section */
.idb-sample{background:#070708;border:1px solid #1a1a1e;border-radius:8px;padding:8px;font-family:'JetBrains Mono',monospace;font-size:9px;color:#818cf8;white-space:pre-wrap;word-break:break-all;max-height:60px;overflow-y:auto;}
.tag{display:inline-block;padding:2px 8px;border-radius:5px;font-size:10px;font-weight:600;}
.tag-page{background:rgba(99,102,241,0.08);color:#a5b4fc;border:1px solid rgba(99,102,241,0.2);}
footer{text-align:center;color:#3f3f46;font-size:11px;margin-top:40px;padding-top:20px;border-top:1px solid transparent;background-image:linear-gradient(#000,#000),linear-gradient(90deg,transparent,rgba(99,102,241,0.15),rgba(139,92,246,0.1),transparent);background-origin:border-box;background-clip:padding-box,border-box;}
/* Export buttons */
.export-btn{background:rgba(99,102,241,0.08);border:1px solid rgba(99,102,241,0.25);color:#818cf8;border-radius:8px;padding:6px 16px;cursor:pointer;font-size:10px;font-weight:600;font-family:'Inter',sans-serif;transition:all 0.25s;display:inline-flex;align-items:center;gap:5px;}
.export-btn:hover{background:rgba(99,102,241,0.15);border-color:#6366f1;transform:translateY(-1px);box-shadow:0 4px 16px rgba(99,102,241,0.1);}
.tab-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:8px;}
.tab-header .d-section-title{margin-bottom:0;padding-bottom:0;border-bottom:none;}
/* Compare mode */
.compare-bar{background:rgba(99,102,241,0.05);border:1px solid rgba(99,102,241,0.2);border-radius:10px;padding:10px 16px;margin-bottom:14px;display:none;align-items:center;justify-content:space-between;font-size:12px;color:#a5b4fc;animation:fadeIn 0.3s;}
.compare-bar.visible{display:flex;}
.compare-btn{background:rgba(99,102,241,0.15);border:1px solid rgba(99,102,241,0.4);color:#818cf8;border-radius:7px;padding:5px 16px;cursor:pointer;font-size:11px;font-weight:600;font-family:'Inter',sans-serif;transition:all 0.2s;}
.compare-btn:hover{background:rgba(99,102,241,0.25);}
.compare-btn:disabled{opacity:0.4;cursor:not-allowed;}
.clear-cmp{background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.25);color:#ef4444;border-radius:7px;padding:5px 12px;cursor:pointer;font-size:11px;font-family:'Inter',sans-serif;}
.clear-cmp:hover{background:rgba(239,68,68,0.15);}
/* Compare overlay */
.compare-overlay{position:fixed;inset:0;background:rgba(0,0,0,0.85);backdrop-filter:blur(8px);z-index:200;display:none;align-items:center;justify-content:center;animation:fadeIn 0.2s;}
.compare-overlay.open{display:flex;}
.compare-modal{background:#09090b;border:1px solid #1a1a1e;border-radius:20px;width:92vw;max-width:1100px;max-height:85vh;overflow-y:auto;padding:28px;box-shadow:0 24px 80px rgba(0,0,0,0.8);}
.compare-modal::-webkit-scrollbar{width:6px;}
.compare-modal::-webkit-scrollbar-thumb{background:#27272a;border-radius:3px;}
.cmp-grid{display:grid;grid-template-columns:200px 1fr 1fr;font-size:12px;}
.cmp-lbl{padding:10px 14px;color:#71717a;border-bottom:1px solid #111113;display:flex;align-items:center;}
.cmp-val{padding:10px 14px;font-family:'JetBrains Mono',monospace;font-weight:600;border-bottom:1px solid #111113;text-align:center;}
.cmp-better{color:#22c55e;background:rgba(34,197,94,0.04);}
.cmp-worse{color:#ef4444;background:rgba(239,68,68,0.04);}
.cmp-same{color:#71717a;}
.cmp-hdr{padding:12px 14px;font-size:11px;font-weight:700;color:#a1a1aa;text-transform:uppercase;letter-spacing:1px;border-bottom:2px solid #1a1a1e;text-align:center;}
/* Dedup groups */
.dedup-group{background:#0a0a0a;border:1px solid #1a1a1e;border-radius:12px;margin-bottom:10px;overflow:hidden;transition:all 0.25s;}
.dedup-group:hover{border-color:rgba(99,102,241,0.25);box-shadow:0 4px 16px rgba(0,0,0,0.2);}
.dedup-header{padding:14px 18px;display:flex;justify-content:space-between;align-items:center;cursor:pointer;transition:background 0.15s;}
.dedup-header:hover{background:rgba(99,102,241,0.05);}
.dedup-children{border-top:1px solid #1a1a1e;display:none;animation:slideUp 0.2s ease-out;}
.dedup-children.open{display:block;}
.dedup-child{padding:12px 18px;border-bottom:1px solid #111113;}
.dedup-child:last-child{border-bottom:none;}
.dup-count{display:inline-block;padding:2px 9px;border-radius:10px;font-size:9px;font-weight:700;background:rgba(234,179,8,0.1);color:#eab308;border:1px solid rgba(234,179,8,0.25);margin-left:8px;}
.action-tag{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:7px;font-size:10px;font-weight:600;background:rgba(168,85,247,0.08);color:#c4b5fd;border:1px solid rgba(168,85,247,0.2);}
.cmp-cb{width:14px;height:14px;accent-color:#818cf8;cursor:pointer;}
/* Enhanced animations */
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes slideUp{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
@keyframes shimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
@keyframes glow{0%,100%{box-shadow:0 0 4px rgba(99,102,241,0.1)}50%{box-shadow:0 0 16px rgba(99,102,241,0.15)}}
::-webkit-scrollbar{width:6px;height:6px;}
::-webkit-scrollbar-track{background:#050506;}
::-webkit-scrollbar-thumb{background:#27272a;border-radius:3px;}
::-webkit-scrollbar-thumb:hover{background:#3f3f46;}
.payload-area{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px;animation:fadeIn 0.3s;}
/* Health-based row highlights */
.row-healthy td:first-child{box-shadow:inset 3px 0 0 #22c55e;}
.row-warning td:first-child{box-shadow:inset 3px 0 0 #eab308;}
.row-danger td:first-child{box-shadow:inset 3px 0 0 #ef4444;}
/* Premium alert cards */
.alert-green{background:rgba(34,197,94,0.04);border-left:3px solid #22c55e;}
.alert-red{background:rgba(239,68,68,0.04);border-left:3px solid #ef4444;}

/* ═══════ PREMIUM UI ENHANCEMENTS ═══════ */

/* ── CSS Variables ── */
:root{--bg-primary:#000000;--bg-card:#0a0a0a;--border-subtle:rgba(63,63,70,0.4);--border-glow:rgba(99,102,241,0.4);--text-primary:#fafafa;--text-muted:#71717a;--accent-blue:#6366f1;--accent-purple:#a78bfa;--accent-green:#22c55e;--accent-red:#ef4444;--accent-yellow:#eab308;--radius-sm:8px;--radius-md:12px;--radius-lg:16px;--shadow-glow:0 0 20px rgba(99,102,241,0.08);--transition-fast:0.15s ease;--transition-smooth:0.3s cubic-bezier(0.4,0,0.2,1);}

/* ── Toast Notifications ── */
.toast-container{position:fixed;top:20px;right:20px;z-index:300;display:flex;flex-direction:column;gap:10px;pointer-events:none;}
.toast{background:linear-gradient(135deg,rgba(10,10,10,0.98),rgba(5,5,6,0.95));border:1px solid rgba(34,197,94,0.4);border-left:4px solid #22c55e;border-radius:var(--radius-md);padding:14px 20px;color:#d4d4d8;font-size:13px;box-shadow:0 8px 32px rgba(0,0,0,0.6),0 0 20px rgba(34,197,94,0.08);backdrop-filter:blur(20px);transform:translateX(120%);animation:toastIn 0.4s cubic-bezier(0.34,1.56,0.64,1) forwards;pointer-events:auto;max-width:380px;display:flex;align-items:center;gap:12px;}
.toast .toast-icon{font-size:20px;flex-shrink:0;}
.toast .toast-body{flex:1;min-width:0;}
.toast .toast-title{font-weight:700;font-size:12px;margin-bottom:2px;color:#fafafa;}
.toast .toast-msg{font-size:11px;color:#a1a1aa;}
.toast.exit{animation:toastOut 0.3s ease-in forwards;}
.toast.toast-error{border-color:rgba(239,68,68,0.4);border-left-color:#ef4444;}
.toast.toast-info{border-color:rgba(99,102,241,0.4);border-left-color:#6366f1;}
@keyframes toastIn{to{transform:translateX(0)}}
@keyframes toastOut{to{transform:translateX(120%);opacity:0}}

/* ── Loading Skeleton ── */
.skeleton-row{height:42px;background:linear-gradient(90deg,rgba(39,39,42,0.3) 25%,rgba(99,102,241,0.05) 50%,rgba(39,39,42,0.3) 75%);background-size:200% 100%;animation:shimmer 1.5s infinite;border-radius:6px;margin-bottom:4px;}
.skeleton-card{height:100px;background:linear-gradient(90deg,rgba(39,39,42,0.3) 25%,rgba(99,102,241,0.05) 50%,rgba(39,39,42,0.3) 75%);background-size:200% 100%;animation:shimmer 1.5s infinite;border-radius:var(--radius-lg);}
.loading-pulse{position:relative;overflow:hidden;}
.loading-pulse::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(99,102,241,0.04),transparent);animation:shimmer 2s infinite;background-size:200% 100%;}

/* ── Stagger Entry ── */
.stagger-in{opacity:0;transform:translateY(16px);animation:staggerEntry 0.45s cubic-bezier(0.34,1.56,0.64,1) forwards;}
@keyframes staggerEntry{to{opacity:1;transform:translateY(0)}}
.stagger-scale{opacity:0;transform:scale(0.92);animation:staggerScale 0.35s cubic-bezier(0.34,1.56,0.64,1) forwards;}
@keyframes staggerScale{to{opacity:1;transform:scale(1)}}

/* ── Tab Content Transition ── */
.tab-fade-in{animation:tabContentIn 0.3s ease-out;}
@keyframes tabContentIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}

/* ── Sort Headers ── */
th.sortable{cursor:pointer;user-select:none;transition:color 0.15s,background 0.15s;position:relative;}
th.sortable:hover{color:#a1a1aa;background:rgba(99,102,241,0.06);}
th.sortable .sort-icon{margin-left:3px;font-size:8px;opacity:0.25;transition:opacity 0.15s;}
th.sortable.asc .sort-icon,th.sortable.desc .sort-icon{opacity:0.9;color:#818cf8;}

/* ── Mini Health Bar (in table) ── */
.health-mini{display:inline-flex;align-items:center;gap:6px;}
.health-bar-bg{width:36px;height:5px;background:rgba(39,39,42,0.5);border-radius:3px;overflow:hidden;flex-shrink:0;}
.health-bar-fill{height:100%;border-radius:3px;transition:width 0.6s ease-out;}

/* ── Mini Sparkline SVG ── */
.sparkline-svg{display:block;margin-top:8px;}

/* ── Animated Health Ring ── */
.health-ring-stroke{stroke-dashoffset:238.76;animation:ringDraw 1.2s cubic-bezier(0.4,0,0.2,1) forwards;}
@keyframes ringDraw{to{stroke-dashoffset:var(--ring-target)}}

/* ── Counter Bump ── */
.counter-bump{animation:counterBump 0.4s ease-out;}
@keyframes counterBump{0%{transform:scale(1)}50%{transform:scale(1.12)}100%{transform:scale(1)}}

/* ── Custom Checkbox ── */
.cmp-cb{appearance:none;-webkit-appearance:none;width:16px;height:16px;border:2px solid rgba(99,102,241,0.25);border-radius:4px;background:rgba(10,10,10,0.8);cursor:pointer;transition:all 0.2s;position:relative;flex-shrink:0;}
.cmp-cb:checked{background:linear-gradient(135deg,#6366f1,#a78bfa);border-color:transparent;box-shadow:0 0 10px rgba(99,102,241,0.3);}
.cmp-cb:checked::after{content:'✓';position:absolute;top:-2px;left:2px;font-size:11px;color:white;font-weight:700;}
.cmp-cb:hover{border-color:rgba(99,102,241,0.6);box-shadow:0 0 8px rgba(99,102,241,0.1);}

/* ── Progress Bar in Machine Card ── */
.machine-progress{height:3px;background:rgba(39,39,42,0.4);border-radius:2px;overflow:hidden;margin-top:12px;}
.machine-progress-fill{height:100%;border-radius:2px;transition:width 1s cubic-bezier(0.4,0,0.2,1);}

/* ── Card Glow Accent ── */
.card-glow{position:absolute;top:-40px;right:-40px;width:80px;height:80px;border-radius:50%;opacity:0.06;pointer-events:none;filter:blur(20px);}

/* ── Enhanced Badge ── */
.badge{transition:transform 0.15s,box-shadow 0.15s;}
.badge:hover{transform:scale(1.05);}

/* ── Metric Card Hover Glow ── */
.d-metric::after{content:'';position:absolute;inset:0;border-radius:12px;opacity:0;transition:opacity 0.3s;background:radial-gradient(circle at 50% 0%,rgba(99,102,241,0.06),transparent 70%);pointer-events:none;}
.d-metric:hover::after{opacity:1;}

/* ── Waterfall Bar Animation ── */
.wf-bar-fill{transition:width 0.6s cubic-bezier(0.4,0,0.2,1);}
@keyframes barGrow{from{width:0}to{width:var(--bar-width)}}

/* ── Row Highlight Stripe (applied on td to avoid anonymous table-cell from ::before) ── */
tbody tr:hover td{background-image:linear-gradient(90deg,rgba(99,102,241,0.08),transparent);}

/* ── Focus Visible ── */
:focus-visible{outline:2px solid rgba(99,102,241,0.5);outline-offset:2px;border-radius:4px;}

/* ── Responsive ── */
@media(max-width:900px){
  .drawer{width:100vw;max-width:100vw;}
  .compare-modal{width:98vw;padding:16px;}
  #fleet-strip{grid-template-columns:1fr 1fr !important;}
  .machine-grid{grid-template-columns:1fr !important;}
  .d-metric-grid{grid-template-columns:repeat(2,1fr);}
  .cmp-grid{grid-template-columns:120px 1fr 1fr;font-size:11px;}
  .wf-row{grid-template-columns:120px 1fr 60px 40px 40px 24px;}
}
@media(max-width:600px){
  .cards{grid-template-columns:repeat(2,1fr);}
  .page-wrap{padding:0 12px 12px;}
  .header-banner{padding:18px 16px 14px;margin:0 -12px 16px;}
  h1{font-size:18px;}
  .d-metric-grid{grid-template-columns:1fr 1fr;}
  table{font-size:11px;}
  th,td{padding:8px 6px;}
  .refresh-bar{flex-direction:column;align-items:stretch;}
  .dtab{padding:8px 12px;font-size:11px;}
  .diff-grid-row{grid-template-columns:100px 60px 60px 1fr;font-size:10px;}
}

/* ── Version Badge ── */
.version-badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:20px;font-size:10px;font-weight:700;background:linear-gradient(135deg,rgba(99,102,241,0.1),rgba(167,139,250,0.08));color:#818cf8;border:1px solid rgba(99,102,241,0.2);}

/* ── Section Icon ── */
.section-icon{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;font-size:11px;margin-right:4px;}

/* ── Empty State ── */
.empty-state{text-align:center;padding:50px 20px;color:#52525b;}
.empty-state .empty-icon{font-size:40px;margin-bottom:12px;opacity:0.5;}
.empty-state .empty-text{font-size:14px;color:#71717a;margin-bottom:4px;}
.empty-state .empty-hint{font-size:11px;color:#52525b;}

/* ── Gradient Divider ── */
.gradient-divider{height:1px;background:linear-gradient(90deg,transparent,rgba(99,102,241,0.2),rgba(167,139,250,0.15),transparent);margin:20px 0;}
</style>
</head>
<body>

<!-- Toast Notifications -->
<div class="toast-container" id="toast-container"></div>

<!-- Overlay -->
<div class="overlay" id="overlay" onclick="closeDrawer()"></div>

<!-- Detail Drawer -->
<div class="drawer" id="drawer">
  <div class="drawer-header">
    <div class="drawer-title" id="drawer-title">Report Detail</div>
    <div class="drawer-sub" id="drawer-sub"></div>
    <button class="drawer-close" onclick="closeDrawer()">×</button>
    <div class="dtabs" id="dtabs">
      <button class="dtab active" onclick="switchTab('overview',this)">Overview</button>
      <button class="dtab" onclick="switchTab('endpoints',this)">Endpoints</button>
      <button class="dtab" onclick="switchTab('failures',this)">Failures</button>
      <button class="dtab" onclick="switchTab('auth',this)">Auth</button>
      <button class="dtab" onclick="switchTab('errors',this)">Errors</button>
      <button class="dtab" onclick="switchTab('waterfall',this)">Waterfall</button>
      <button class="dtab" onclick="switchTab('console',this)">Console</button>
      <button class="dtab" onclick="switchTab('storage',this)">Storage</button>
    </div>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</div>

<div class="header-banner" style="text-align:center;padding:32px 32px 24px">
  <div class="rw-logo"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAIACAMAAADDpiTIAAAAwFBMVEVHcEwKoYEIn4CtW6Pwj3ciWU4dmpl0jY2lhZs4jZ77rmMvMDB7W6cvMDAGm34vMDB7W6f6rGQvMDDiYZbNWaL0en/+x1svMDBEkc1Bt9n+x1uUzHZMeLyUzHbjYpY4tOSUzHY4tOTxZ432kWxMeLxMeLxoZ7DxZ41MeLyUzHbMWaJbwX8vMDDNWaJ7W6fxZ40QsouUzHY4tOQAjnf2kmxMeLz+x1tZv5h9x4T6qmUJo4LiYZZAmtOoWqTzdoH1hnVD/UfPAAAALHRSTlMAg7RONiNWDyM6W+rBVdnKgoqjbNy83YBs8bBhmeyVk5nE2tzF9fTw48y14U/H5ykAABWbSURBVHja7Z17V+JKFsULSDiJXEBBFG1FRV2gY0/jA7Sde/t+/281VaCUL0hIVeKpyv71zKxZM3/1PZtz9nkkEQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJEEURVFQC4LaJ9T/GkURkQD+QVEsY7wtub6+3pX8/MSuRP6fg0G3K9UQRRCCH1CkAv+X5L8L/vmZyIsUpBAiAdxFxv5t5BMEsCInDLpQgZPUtnXkMyhAsyuFcN0NBHAEUj98HXtDBWiuBzU4RO5QFOvgWxOA5rpbC1AQuEI6+NYVoNm9hingCMXbOvqJ/DRCOUNogBUrHJ/lFKBRvhAa4EKkf/oFpAANNMAAyhJ9nQLMNVBDY2CC+aBHx7RQBWh24Qm/CdKe31AA5qUgQBooGlK2z4SfNrkeIA1omPq+1SkAjtAxYoPw208BujOEBIqAYrPo208Bmt0BrghyJqrJ8LMVgJJADRJwIvzzGgAJOIWt8OsUAAk4BKnwOyGAuQQEsItB+IusAVoCOCGyiXL+Tgng56/RAE2hvYWPaaiLqgGa//36NcRcgMvU71sEIOlBAgy9X1E1QDGCFTAkltnfYQHIOgArYABZz/7F1gDFqNfFVMBg6u+8AH6hH8iI8v5eCEDWASQBXuavMBOgkwBuhrj0ft8iAAwFOP78ixCAZoiOkI35L1QAmiE2ROmIVPjdF4B2gdoJwAgkQ7X/FkRRbYBmNIQXTNv8eSkAeMH0sx9PBYCpEJvyLynSA2h66AZWQ0UWgEIzgGaEuSAbC1CMANAN8M0BxZYADYwAEwUULADNEEZgNYUNAoovAZohnh1gkAMKzwBYEafDi12AFMBahrCCqyloG/hPEcsgNAN898HfIwBND83AmhxQAgFAAWtzQAkEMMJcuNjnATWFe0BsBhgqgIEARhgJfZ8P+KcwAWAoyDIH5G0BkAOMoVwV8JOFAJAD1ivAUQHICoAcwPxGiIcFQC+QQLRdAgEgBxSgALYWAAooYD3MOwHMFYCp8BoF+C8A7AXWsu1Y/FcLAIeCXHIAtwQABRR8JLQ751qyq+AggBGuxArIAX/9tb29XYtrQRRECwL1r6BW63YHg+tdSz0AFMDvWFhGvhaRQqyAJFFU617v2kwAGApbWw0Z/Oo3/KgTBd2BLAwFCUAzggKsrod18ElsjhSBNAhG8cc44JsUoIMfk9llmhJB/gLQ4FTYzqGgzvumkDIF1iwgjsUL8gF/bceRzW/UDq7zTQCaYVcAo/Wwin5EwjJRMNjdLAGgFShWATr11yivCnS9mzEB4DogdwXoH3+uNnSwmzL+MILfcSCwLcOfM1H3OncBjGADMn1DSLn+3CEtgcT4Yx5UZA7YrpEoiKh2vZEDxHGAZejzsfBfMYkCiWq7uSQAPQ0QYC3bH8IvCqe2uz7+mAYUpgCDvs/MDu6uKQCYBuQMbZs2fubo2ZBRAsA7ZU0UsG1U/M1HQ1/HH73gO4hy+q6EQfa3Wgd0/FEEviC+OMpHATXj7G8OBddaAHbxpROgo+n0yOfh5iIJ/LKPJ0Wgfjn1XAHRtfr928eP86DoYqo48uIvs4ru8NcnsBVacDSdc3kUC3+hWm+k44Zx0Bvi8bQMChDB4AsF4DRAOcBXLi+8rgLUXSgAw4B39MfTsihABMoIYBjwjlg5QM3Y6yogot4IPvBDAbicvuPCcwUMRigCHx1guRRgvR8cDR1OAcoBlkwB1B1iHrgk1gVAM64Lr6nZrgLupgCSDrCECgiGWAot6E+/5rLurKZTEfTQCq5OAIoxFFCGVrB/OV3FuO/mXyktNbsKGNaEg6gtYGkVEPSQAmQCWMOl7wqw6QT/nDvoAtQQGAqww78PO879wyKZANbh+5GQVQU8PDw4lwISEkAJjoSoO7SWAB6cSwEqASRy6bcChCUF/Pn3wb0UoFqA0ivA0onInwfFjnCK+roEUJoTERrYcQAKtxoBNQSEAoSgnhUH4F4KiKep8VsB0dBCAXAwBVxM03MRO2ZwC2oGdQJwLwXoO4BUVcDn1ZA2gkYJQOHQifjRdA0lOxKKBiOzFnDJ+ZZwhHg8TaQ8x8JBz6wAaJx5c5QcAkEBmtrQsAC4ZgNXDoHKuh7ujmzE3515cH88hQLMpgG6ADiYAtQtOBRgPg3Q8dc4YQPlHhAKsFAEdAHQ9Bz4R6T2gNkY+3sgEA0sxN+RnWAGC6iXg8JXgmGGCYDGpWmgnAJm5tLfHNAdGfz+NeeCO8oCQgGfiXqZfv/u2UC6MBKAvyciteHG8XeyBqy7BCn1kRANssXftVFAUgUo76loMNws/m7WABpPjbnw1AcMDOKv6QnW1KdrKPuZ2HAD/+9qDfiyAmA3uKCbbf6rcOUqIBpPLeDrPCjqbZ7+HRsH120IYByJ/KEwbMbNV+IwFAXQHaWKv8M14Eg3gYwHwmFzv9NpSxovtCWd/WZM35gCdPp3uAZEF/wTQLzfkYG/+QIphE4zLDwFJP/83TkLeT0G5DoNpni/3bhZS6O9H9K3pICE8DtxHdy/ZNwCULjfvkmFzANUTApIDr9TO+HoiG8CoOZ+4yY17f2YCkwBf77I/i4OA+MLrgmAmh0d/rQSEHkwGCUWf3cbwbqFCpBLAoh1+DeRQJjLeaDZr19xznRSSn0LCaAvrEOy9mei3aS8NwJ//l2G330TYMMC5LAGaLZvstLohMI2wQa537GjgHjMcAgUSu9nQMN+EuhtkvpdOgyjmKEFbHZuDLGeBLoy+Cr6JrB0gdTntwaS1d+YTtO2Dfy67jvfCJKFJrAubEIf0z8LL0g7D2/wyARYWAWPiWH8rRuB4CEVzp0FxcwqQKibf1Ma+2RTAL0HU845mgALFiC2Gv8bi1hVQFINcPQm4Mi4BxwT1/jbVUBw/uCjCxxzGgMv48+xCgQ9H10gmU+BYovjnxsNPyf4VQ1wfh8Um4+B7QlA+n/rtJvCFlvnHpqAPqMK0Gzc5EA7FJaI1grA0cNAcw9Yz3v9w2cqvOOhAMbGPUDM1QAu2Sc2NYCdC4zGXB4KJW0A7RtBNo0gOxcYj7lsguMXA8DaBqwUgLOnwf1LJrdA1L7Jj8Y+GxPATQBHl0yawOaNhm8vuOWdCzxi8laAcFkAWHcCkW/DYLpgYgFeHCB7H+hbGxAZC8COBQilA3AiBawxAU4+IRiPWVwDqhsQJ1IAZTIBjD8eUB+zOAaKZQJwIwUEnvWB/bHpe4GYz4A0jSaLdQCzPtB4DHDkhgNQdEiYQ54J4IiDByS5BSyARsjiNphVH0jGAohZb4Hesw8BGD0W+Lf88wlyYAj0SpvFLJCVAMKLxKjPufv77k7+e/5HoZsA/lNgyzUg8GoQEF8kBF+F/WsWKrgQ5tCiAjhSA4LzcghAxj4JJYIjYQ41bgqiI8yJej5dBKwQgA5+EicOVQA7ZwFRz6dRYH2c6bev6TuwB9I0mjm0AU6/KKY+Noi+oi7MWU6BnDABfgmgf2kQfkXskgWwMwzseiUAk/AryJ0pgDYBNgcBjr8qqp/g/BIhlzygugxjIACeGUCGPwNn5JIHtOICKTj3MAPo8BcvgM6NwhkBiC2PBEBHuvhnFIBTTYCVNsCnDLAQgAw/BLCJAPzZBtGRQfwVJ8T7gZA8nhIMen4J4M6EE3LkGkgfBkIA7wTw9x0EUGYBnNxBABDAtwqAIIAvKY0AkAG+BgKAAEoiALSBX1IeAbg3CIIAIAAIoMTLIK9GwW8EgHVwQQL4zUgAom8qgDIehBgKYMZoG8hDAI6dhJllgN8zrwTg2k1ghyxkALP4eyaAqHRn4WLLJPwKVjeBB3dmxKV7MER0DeO/x0kAdWMBlO7RMNrJGv7fM34CMM4AfWFOeFMUbfo+AcjwMxRAbCqAE+5vCbZuAaKeQfgVh6wEcGYqABfeEqotQNEC0Nlfc8jq8XBTAZy58J7gV9pFfzJAh5+rACJTARzw/lSI/QogApPwK1i9IUQKwBBy5T2Rll4RJLY2Dj9nAdDJnSGxOy+KbFsR65ZJ9BWcdkFCGAug704NaBb1EXkdff4CMJ4FnzD+YGAe3w2iw9nv39mjz2wVoCZB5m2AI2+KawobRHszxe9VKvgtma1jzzcBkCMpwE4CEMHsDb8/MkvmkJcAYuM+MBYS/odhtr4btjXLBNNBoA0B9Pl/NdDm52N3ZpvDdw4kBJ3xcIFCdPhPgRV7M0OYfTRKnN3xMAGCGtxPgRQ0S40TXaCFQcBZzPrb8UsHyMQC7HETQP+AiQkQ1OHeAkp2vBNA/YDFLFARtrkXACEOZ+twrwsUItICMHo8jPOng3QBMB8DedYFCkEHbEyAoP0G6w5AiC1zAQhunNxxMQE5LYUa+yTYWAB2TYASAJsaIAS1Wcc/OvTOAwpRvzPlLBKCrxHskGBUAZitghTR3R2TdcCcuM1zBPxSATwbBM854FQDhGi22cZfVgD/PKAaBnOZBs+hZptp/EWwN/NtE/DiAlkcBtr3AQ278aetmYceUIj47o7LRnDZDbLz/4YVgOVjYdoFGnNAwi6dBo+3gdjpATR7giF0xq0GqJlgm138ZQ/gpQUQdMKuBkianYZZ+g+FZWhv5uEcUNG/YzULeiE0WQy0mySWcDkFYPZykPfPiLPZCWso7PD5+UsOZ35agPkDgrxGAWYjgUYnFjkQzWZejoFeTACjleD7OtBubBj+1+zP0AIytQBzE8BrHJxZAu1OMxTv4HMKwnQK8PpwAJ+zkI+EzU47Zfj3l79+lhaQ4yboxQQwTgFzCex3GsmlvxmTeAO3KSCzNwN8WAdwTgGKUOaBxvrUH4q38JsC8rUANk6DDx6ffohcISJVDBqNxs1SCfK/Nhoy8YdEIldIJQDvDoJt1YADGf3b29urSOSMirJUQVNWhPmf/WYz1r979gmAbwUwqgEq+gt+CF+RCcDrCqCeDzIMv+KKscItJAAPzwENp8E6/J6ngEUC8O6RkHecmYZfccX6r2g2A/B0FbyknyH8t584FV5yOPO9AmR4QkyG/zNXsfAQmQB8HgNmqgE6+b/nlPnfMtsWoAQVQIi+QfHXXHnoA4O9ElSAjR4TP3i6Xcmpfz6Qtmb+ngJo6CR7+ve9FfT5FEDTz2r+/W8FyYIC+Juj6GzT9F8eHyhHgb5XAF0DUsW/bEVAKsD3CqDHwcnlv3xFQCnA5yHAnOgk5fCnlEVAKsDjIYBeCRr+/hXHx14WARHs+TsE0LehBvHXXLnx991cAX4uAjUnyfm/zEVABIcevRUgwQYa/P4VP6AAN44BP3CW0P+lxlMbIBXgrwVU1NPFv7S9oHo+wOcEsPpdEUnxL81tiFSAj1PAJf2VBhAKWFYBP3vABXSwLv6wAQra8TcBCNHPYABKdBzyogBvE4AaBmUzAOW5EJwrwNsEIOhkXQFAK/CqAL/2gO9TQFIBwERQKWDPpz3g2hSg449W4N1y0M8EoFKAcQHQHPubA7b2fFoDrU4BT7dQwKoq4NEa6HMK0AkAClhZBXxMAJKTdw4QClijAB8TgHpGxDwBaI5LrADnWgCdAnQCMOe4rL2AowngZSOgEwCqwLrVkD9DwDf0dQKwwrGHjwwuFeDLFuAtdJYtAZTqodGlAtw/BFpxIZ4qAZT8UniuAMfeDJx6GnRwa5Fjb7fDUgGeDIHfUj9bNwTEfcA7okNvZkDvWkEdOzQD66FDf1pA/bT4GwuIZiBRAS69FzYd/adb+1x5+sSIoB1vWsAlp7dQQNb3yOy53AK+Eh3fajARSM4BHjnABT9ub5EENlGAVwVAEi2KALxg+iMhD2aAb/lxdYsksNly0PEl0Afox/FtbknASwls7flTAHQRyCkJROIbieuUkwJ8GAHkWQQ0p99XB6hSva+EOSnAjw7gldN5EfDLDFK9ei+p5qOAwJ8CoKDT2xz5T4VE4YQq/C8KAMWPgzRPj5NJqxKSKBCKKzL0UMAG5NYJPE0kSgIxCUlB4W/dv6Hq6/PLNqGcbMDj5JWqlECB4YcCWPSCKv6FSoDqOvyaFhSQCP24yiv+mla1Tjk7/5fwIwdwsAE6/pocJRAuf/zIASxswGQF1ZhIWIZC2favo1X3aHLnxDRAtn+rUD1BSDajryp/EnUBEohs2oAV8deOsB5bcv11OfJNQQsKMFgK2I2/1gAJI8K48s72oQpwMYKPk1S0pAjC7Ls+Hf1UtCpQQAE2QM//8hCBzvutRfChAIatwIr4J9YDhVgDKeoV6fiyAgUUMhGcZEMlg0q9HktCBc0JFbGkLlP+a86HAnIjMDeCjxMzWq1WVVGZU1W0WpPneytUsBxMIL4yjn8u3N9DAUI40Ao8TXLh+R4KEMIFBTxyFwAUkEIB7OJvoQLgSKiQRwUm7BOApAUFpFSAlwkABwLJRAsFcHGAMgFAAcVC6qlhNgVACsA2VSwH10OnjBKAQQXAkZDBWoBN/J/voYBPMHSCbglAKgCLgSQF8Ij/phUAJyL2egEWAni+zwsowGYv8OieAJADLFaBp4l7AkAOsKiAR9csAM7E7J4KT5wUAI6EEomvPK4AUEAKgtNUFcBZAUABVi5FJ+4KACciFsbCTy4LACci5s3Ao6secEEVVcDACuZcAZ6hAA5Ea8vA08TtDIATkVQK8FkAUIDRe4QenfaAUICxEZh4IAD0AqnKgL8CwGow+2rgaQIPUBa+TAJPzmcAbAVTE32RBB5dFwCuxDfqBk6P/RJAq4L0b3Ys+Oi0B4D72xj60BBOXM4A2AWaT4UmE2d3AXg+JCuBdgJPE1dLAMy/WRJ4lcDEzRrQqqL6G84ErlzOANU6qr8pi47wycUMgN7PVh1wUwBVPBpqbz3gngAQfptQpeWWADD4tU1cabmjgCpaP8ckYDf8GPzl98k+/hmgVUHxz/WjnbwFIBt/hD9PiCotvjUAY78ioEqVZQpowfnnj/6AKzcBYOpXKBRXqpxqQBXOr2gorleZCKBVwcrnM671BM/ZjR9+/N8Gkb00gKbfUWw5ws2Dj2MPLkQVCxp4RvRdJq4bi2CTjh+2jx9kqoHn1NGPEX2mhEoEuQhA//QRfd4QhVmXhs/J7T6h7rsBqXJgTQCtFiZ9DjI3BdVWy0ABKvTVCiY9DkPqm/CpdfAh8pU6tvteQFGsdCCFsEYJ+rPyFRX5OITZ8w2iKIwldUllTlVRWVCXxHEcwuiVARI0/485QkUcUQcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAG/B/FlA0FvXAO1gAAAABJRU5ErkJggg==" alt="Restroworks"><span class="rw-logo-text">Restroworks</span></div>
  <h1>📡 <span class="gradient-text">Master Report Dashboard</span></h1>
  <p class="subtitle"><span class="live-dot"></span>Live aggregation from all machines &nbsp;•&nbsp; ${getLocalIP()}:${PORT} &nbsp;•&nbsp; <span style="color:#7dd3fc">Click any row to drill down</span></p>
  <span class="version-badge" style="position:absolute;top:16px;right:32px">⚡ v3.0</span>
</div>

<div class="page-wrap">

<div class="refresh-bar">
  <div style="display:flex;flex-direction:column;gap:3px">
    <span id="last-refresh">Loading...</span>
    <span id="new-arrival" style="display:none;color:#22c55e;font-size:11px">✅ New report arrived!</span>
  </div>
  <div style="display:flex;gap:8px;align-items:center">
    <span class="countdown" id="countdown">30s</span>
    <input class="search-box" id="search" placeholder="🔍 Filter by name..." oninput="filterTable(this.value)"/>
    <button onclick="manualRefresh()">↻ Refresh Now</button>
  </div>
</div>

<!-- Compare Bar -->
<div class="compare-bar" id="compare-bar">
  <span id="compare-info">Select 2 reports to compare</span>
  <div style="display:flex;gap:8px;align-items:center">
    <button class="compare-btn" id="compare-go" disabled onclick="showComparison()">⚖️ Compare Selected</button>
    <button class="clear-cmp" onclick="clearCompare()">✕ Clear</button>
  </div>
</div>

<!-- Compare Modal -->
<div class="compare-overlay" id="compare-overlay" onclick="closeCompare()">
  <div class="compare-modal" id="compare-modal" onclick="event.stopPropagation()"></div>
</div>

<div id="summary-cards" class="cards"></div>

<div id="fleet-strip" class="fleet-strip"></div>

<div class="section-title"><span class="section-icon" style="background:rgba(167,139,250,0.1)">💻</span> Machines <span style="color:#52525b;font-weight:400">— click to filter</span></div>

<div id="machine-grid" class="machine-grid"></div>

<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
  <div class="section-title" style="margin-bottom:0"><span class="section-icon" style="background:rgba(34,197,94,0.1)">📋</span> All Reports <span style="color:#52525b;font-weight:400">— click row to drill down &nbsp;|&nbsp; ☑ compare</span></div>
  <button class="export-btn" onclick="exportAllReports()">📥 Export All Reports</button>
</div>
<div class="table-wrapper">
  <table>
    <thead><tr>
      <th style="width:36px;text-align:center" title="Select to compare">⚖️</th>
      <th class="sortable" data-sort="time" onclick="sortTable('time',this)">Time <span class="sort-icon">⇅</span></th>
      <th class="sortable" data-sort="tester" onclick="sortTable('tester',this)">Tester <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="health" onclick="sortTable('health',this)">Health <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="requests" onclick="sortTable('requests',this)">Requests <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="failed" onclick="sortTable('failed',this)">Failed <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="avg" onclick="sortTable('avg',this)">Avg <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="p95" onclick="sortTable('p95',this)">P95 <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="slow" onclick="sortTable('slow',this)">Slow <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="jserr" onclick="sortTable('jserr',this)">JS Err <span class="sort-icon">⇅</span></th>
      <th class="sortable" style="text-align:center" data-sort="auth" onclick="sortTable('auth',this)">Auth Vuln <span class="sort-icon">⇅</span></th>
      <th style="text-align:center">Bills</th>
      <th class="sortable" style="text-align:center" data-sort="success" onclick="sortTable('success',this)">Success% <span class="sort-icon">⇅</span></th>
      <th style="width:20px"></th>
    </tr></thead>
    <tbody id="reports-body"></tbody>
  </table>
</div>

<footer>
  <div style="display:flex;justify-content:center;align-items:center;gap:12px;flex-wrap:wrap">
    <span>Posist Central Report Server</span>
    <span style="color:rgba(99,102,241,0.3)">•</span>
    <span>Auto-refreshes every 30s</span>
    <span style="color:rgba(99,102,241,0.3)">•</span>
    <span class="version-badge">v3.0</span>
  </div>
  <div style="margin-top:8px;font-size:10px;color:#3f3f46">Built for Posist QA Team</div>
</footer>

</div><!-- /page-wrap -->

<script>
let allReports = [];
let activeRowIdx = -1;
let activeTab = 'overview';
let machineFilter = null;
let prevReportCount = 0;
let countdownVal = 30;
let countdownTimer = null;
let compareSelection = []; // indices of reports selected for compare
let sortCol = null, sortDir = 'desc'; // table sorting state
let isFirstLoad = true; // track first load for skeleton

/* ── Helpers ── */
function fmt(ms) {
  if (!ms && ms !== 0) return '—';
  if (ms < 1000) return ms + 'ms';
  return (ms/1000).toFixed(1) + 's';
}
function fmtBytes(b) {
  if (!b) return '—';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b/1024).toFixed(1) + ' KB';
  return (b/1048576).toFixed(1) + ' MB';
}
function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
function scoreColor(s) {
  if (s>=90) return '#22c55e'; if (s>=75) return '#6366f1';
  if (s>=60) return '#eab308'; if (s>=40) return '#f97316'; return '#ef4444';
}
function scoreBorderClass(s) {
  return s>=75?'healthy':s>=50?'warning':'danger';
}
function badge(val,good,warn) {
  const cls = val<=good?'badge-green':val<=warn?'badge-yellow':'badge-red';
  return '<span class="badge '+cls+'">'+val+'</span>';
}
function methodBadge(m) {
  const c = {GET:'m-get',POST:'m-post',PUT:'m-put',DELETE:'m-delete',PATCH:'m-patch'}[m]||'m-get';
  return '<span class="method-badge '+c+'">'+m+'</span>';
}
function statusBadge(s) {
  const c = s>=500?'s-5xx':s>=400?'s-4xx':'s-2xx';
  return '<span class="badge '+c+'">'+s+'</span>';
}
function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function gradeLabel(avg) {
  if (avg<100) return '<span style="color:#22c55e">⚡ Excellent</span>';
  if (avg<300) return '<span style="color:#6366f1">🟢 Good</span>';
  if (avg<700) return '<span style="color:#eab308">🟡 Avg</span>';
  if (avg<1500) return '<span style="color:#f97316">🟠 Slow</span>';
  return '<span style="color:#ef4444">🔴 Critical</span>';
}

/* ── Toast System ── */
function playBellSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const notes = [830, 1050, 830]; // bell-like frequencies
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.3, ctx.currentTime + i * 0.15);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.15 + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.15);
      osc.stop(ctx.currentTime + i * 0.15 + 0.4);
    });
  } catch(e) { /* audio not supported */ }
}

function showToast(title, msg, type) {
  const container = document.getElementById('toast-container');
  const icons = {success:'✅', error:'❌', info:'ℹ️', warning:'⚠️'};
  const t = document.createElement('div');
  t.className = 'toast' + (type==='error'?' toast-error':type==='info'?' toast-info':'');
  t.innerHTML = '<span class="toast-icon">'+(icons[type]||'📬')+'</span><div class="toast-body"><div class="toast-title">'+esc(title)+'</div><div class="toast-msg">'+esc(msg)+'</div></div>';
  container.appendChild(t);
  setTimeout(()=>{t.classList.add('exit');setTimeout(()=>t.remove(),400);},4500);
}

/* ── Mini Sparkline Generator ── */
function miniSparkline(values, color, w, h) {
  if (!values||values.length<2) return '';
  const min = Math.min(...values), max = Math.max(...values), range = max-min||1;
  const step = w/(values.length-1);
  const pts = values.map((v,i)=>(i*step).toFixed(1)+','+(h-((v-min)/range)*(h-4)-2).toFixed(1));
  return '<svg class="sparkline-svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'"><polyline points="'+pts.join(' ')+'" fill="none" stroke="'+color+'" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.7"/><circle cx="'+pts[pts.length-1].split(',')[0]+'" cy="'+pts[pts.length-1].split(',')[1]+'" r="2" fill="'+color+'" opacity="0.9"/></svg>';
}

/* ── Animated Counter ── */
function animateCounters() {
  document.querySelectorAll('[data-count-to]').forEach(el=>{
    const target = parseFloat(el.getAttribute('data-count-to'));
    const isFloat = String(target).includes('.');
    const suffix = el.getAttribute('data-count-suffix')||'';
    const duration = 600;
    const start = performance.now();
    const from = 0;
    function tick(now) {
      const elapsed = now - start;
      const progress = Math.min(elapsed/duration,1);
      const eased = 1-Math.pow(1-progress,3); // ease-out cubic
      const current = from+(target-from)*eased;
      el.textContent = (isFloat?current.toFixed(1):Math.round(current))+suffix;
      if (progress<1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}

/* ── Loading Skeleton ── */
function showLoadingSkeleton() {
  document.getElementById('summary-cards').innerHTML = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px">'+Array(8).fill('<div class="skeleton-card"></div>').join('')+'</div>';
  document.getElementById('machine-grid').innerHTML = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">'+Array(3).fill('<div class="skeleton-card" style="height:160px"></div>').join('')+'</div>';
  document.getElementById('reports-body').innerHTML = Array(5).fill('<tr><td colspan="14"><div class="skeleton-row"></div></td></tr>').join('');
}

/* ── Export Utility ── */
function downloadCSV(filename, headers, rows) {
  const csvContent = '\\uFEFF' + [headers.join(',')].concat(rows.map(r => r.map(c => '"'+String(c==null?'':c).replace(/"/g,'""')+'"').join(','))).join('\\r\\n');
  const blob = new Blob([csvContent], {type:'text/csv;charset=utf-8;'});
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(function(){ document.body.removeChild(link); URL.revokeObjectURL(link.href); }, 1000);
}

function downloadJSON(filename, data) {
  const blob = new Blob([JSON.stringify(data,null,2)], {type:'application/json'});
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(function(){ document.body.removeChild(link); URL.revokeObjectURL(link.href); }, 1000);
}

function exportTabData(tab) {
  if (activeRowIdx < 0) return;
  const r = allReports[activeRowIdx];
  const name = (r.testerName||r.machineId||'report').replace(/[^a-zA-Z0-9]/g,'_');
  const ts = new Date(r.timestamp).toISOString().slice(0,10);

  if (tab === 'overview') {
    const t = r.trend||{};
    downloadCSV(name+'_overview_'+ts+'.csv',
      ['Metric','Value'],
      [['Health Score',t.healthScore],['Total Requests',t.totalRequests],['Failed',t.failed],['Avg Duration (ms)',t.avgDuration],['P95 (ms)',t.p95],['P99 (ms)',t.p99],['Slow Calls',t.slowCalls],['JS Errors',t.jsErrors],['Network Failures',t.networkFailures],['Redundant Calls',t.redundantCalls],['Success Rate %',t.successRate],['Throughput req/s',t.throughput],['Total Size Bytes',t.totalSizeBytes]]
    );
  } else if (tab === 'endpoints') {
    const stats = r.endpointStats||[];
    downloadCSV(name+'_endpoints_'+ts+'.csv',
      ['Method','Path','Calls','Avg(ms)','P95(ms)','Failures','TotalSize','RedundantCount'],
      stats.map(s=>[s.method,s.path,s.count,s.avg,s.p95,s.failures,s.totalSize,s.redundantCount])
    );
  } else if (tab === 'failures') {
    const fails = r.failedCalls||[];
    downloadCSV(name+'_failures_'+ts+'.csv',
      ['Method','Path','Status','Duration(ms)','Action/Step','RequestPayload','ResponsePayload'],
      fails.map(f=>[f.method,f.path,f.status,f.duration,f.stepName||'',f.requestPayload||'',f.responsePayload||''])
    );
  } else if (tab === 'auth') {
    const vulns = r.vulnerableApis||[];
    downloadCSV(name+'_auth_vulns_'+ts+'.csv',
      ['Method','Path','FrontendAuthType','BackendNoAuthStatus'],
      vulns.map(v=>[v.method,v.path,v.frontendAuthType||'Bearer',v.backendNoAuthStatus||200])
    );
  } else if (tab === 'errors') {
    const jsErrs = r.jsErrorsList||[];
    const netFails = r.networkFailuresList||[];
    const rows = [];
    jsErrs.forEach(e => rows.push(['JS Error',e.message,e.stepName||'','','']));
    netFails.forEach(f => rows.push(['Network Failure',f.errorText||'',f.stepName||'',f.method,f.path]));
    downloadCSV(name+'_errors_'+ts+'.csv',
      ['Type','Message','Action/Step','Method','Path'], rows
    );
  } else if (tab === 'waterfall') {
    const steps = r.stepTimings||[];
    downloadCSV(name+'_waterfall_'+ts+'.csv',
      ['Step','DurationMs','ApiCalls','ApiFailed'],
      steps.map(s=>[s.name,s.durationMs,s.apiCallCount,s.apiFailedCount])
    );
  }
}

/* ── Dedup Toggle ── */
function toggleGroup(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('open');
  const arrow = document.getElementById(id+'-arrow');
  if (arrow) arrow.textContent = el.classList.contains('open') ? '▲' : '▼';
}

/* ── Compare Functions ── */
function toggleCompare(idx, ev) {
  ev.stopPropagation();
  const pos = compareSelection.indexOf(idx);
  if (pos >= 0) { compareSelection.splice(pos, 1); }
  else if (compareSelection.length < 2) { compareSelection.push(idx); }
  else { compareSelection.shift(); compareSelection.push(idx); }
  renderCompareBar();
  renderTable(document.getElementById('search').value);
}

function renderCompareBar() {
  const bar = document.getElementById('compare-bar');
  const info = document.getElementById('compare-info');
  const btn = document.getElementById('compare-go');
  if (compareSelection.length === 0) { bar.classList.remove('visible'); return; }
  bar.classList.add('visible');
  const names = compareSelection.map(i => allReports[i]?.testerName || allReports[i]?.machineId || 'Report');
  if (compareSelection.length === 1) {
    info.innerHTML = '☑ <strong>' + esc(names[0]) + '</strong> selected — pick one more to compare';
    btn.disabled = true;
  } else {
    info.innerHTML = '⚖️ Comparing <strong>' + esc(names[0]) + '</strong> vs <strong>' + esc(names[1]) + '</strong>';
    btn.disabled = false;
  }
}

function clearCompare() {
  compareSelection = [];
  renderCompareBar();
  renderTable(document.getElementById('search').value);
}

function closeCompare() {
  document.getElementById('compare-overlay').classList.remove('open');
}

function showComparison() {
  if (compareSelection.length !== 2) return;
  const a = allReports[compareSelection[0]], b = allReports[compareSelection[1]];
  const ta = a.trend||{}, tb = b.trend||{};
  const nameA = esc(a.testerName||a.machineId||'Report A');
  const nameB = esc(b.testerName||b.machineId||'Report B');

  function cmpRow(label, valA, valB, lowerIsBetter) {
    const diff = lowerIsBetter ? valB - valA : valA - valB;
    const clsA = diff > 0 ? 'cmp-better' : diff < 0 ? 'cmp-worse' : 'cmp-same';
    const clsB = diff < 0 ? 'cmp-better' : diff > 0 ? 'cmp-worse' : 'cmp-same';
    const fA = typeof valA === 'number' && label.includes('(ms)') ? fmt(valA) : typeof valA === 'number' && label.includes('%') ? valA.toFixed(1)+'%' : valA;
    const fB = typeof valB === 'number' && label.includes('(ms)') ? fmt(valB) : typeof valB === 'number' && label.includes('%') ? valB.toFixed(1)+'%' : valB;
    return '<div class="cmp-lbl">'+label+'</div><div class="cmp-val '+clsA+'">'+fA+'</div><div class="cmp-val '+clsB+'">'+fB+'</div>';
  }

  const modal = document.getElementById('compare-modal');
  modal.innerHTML = \`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <div style="font-size:16px;font-weight:700;color:#fafafa">⚖️ Report Comparison</div>
      <div style="display:flex;gap:8px">
        <button class="export-btn" onclick="exportComparison()">📥 Export</button>
        <button class="clear-cmp" onclick="closeCompare()" style="font-size:14px;padding:4px 10px">✕</button>
      </div>
    </div>
    <div style="font-size:11px;color:#71717a;margin-bottom:16px">\${fmtTime(a.timestamp)} vs \${fmtTime(b.timestamp)}</div>
    <div class="cmp-grid">
      <div class="cmp-hdr">Metric</div>
      <div class="cmp-hdr">💻 \${nameA}</div>
      <div class="cmp-hdr">💻 \${nameB}</div>
      \${cmpRow('Health Score', ta.healthScore||0, tb.healthScore||0, false)}
      \${cmpRow('Total Requests', ta.totalRequests||0, tb.totalRequests||0, false)}
      \${cmpRow('Failed Requests', ta.failed||0, tb.failed||0, true)}
      \${cmpRow('Avg Duration (ms)', ta.avgDuration||0, tb.avgDuration||0, true)}
      \${cmpRow('P95 (ms)', ta.p95||0, tb.p95||0, true)}
      \${cmpRow('P99 (ms)', ta.p99||0, tb.p99||0, true)}
      \${cmpRow('Slow Calls (>1s)', ta.slowCalls||0, tb.slowCalls||0, true)}
      \${cmpRow('Success Rate %', ta.successRate||0, tb.successRate||0, false)}
      \${cmpRow('JS Errors', ta.jsErrors||0, tb.jsErrors||0, true)}
      \${cmpRow('Network Failures', ta.networkFailures||0, tb.networkFailures||0, true)}
      \${cmpRow('Auth Vulnerabilities', ta.authVulnerabilities||0, tb.authVulnerabilities||0, true)}
      \${cmpRow('Redundant Calls', ta.redundantCalls||0, tb.redundantCalls||0, true)}
      \${cmpRow('Throughput (req/s)', ta.throughput||0, tb.throughput||0, false)}
      \${cmpRow('Bills Passed', ta.billsPassed||0, tb.billsPassed||0, false)}
      \${cmpRow('Bills Failed', ta.billsFailed||0, tb.billsFailed||0, true)}
      \${cmpRow('Total Data Size', ta.totalSizeBytes||0, tb.totalSizeBytes||0, false)}
    </div>
  \`;
  document.getElementById('compare-overlay').classList.add('open');
}

function exportComparison() {
  if (compareSelection.length !== 2) return;
  const a = allReports[compareSelection[0]], b = allReports[compareSelection[1]];
  const ta = a.trend||{}, tb = b.trend||{};
  const nameA = a.testerName||a.machineId||'A';
  const nameB = b.testerName||b.machineId||'B';
  downloadCSV('comparison_'+nameA+'_vs_'+nameB+'.csv',
    ['Metric', nameA, nameB],
    [['Health Score',ta.healthScore,tb.healthScore],['Total Requests',ta.totalRequests,tb.totalRequests],['Failed',ta.failed,tb.failed],['Avg Duration',ta.avgDuration,tb.avgDuration],['P95',ta.p95,tb.p95],['P99',ta.p99,tb.p99],['Slow Calls',ta.slowCalls,tb.slowCalls],['Success Rate',ta.successRate,tb.successRate],['JS Errors',ta.jsErrors,tb.jsErrors],['Net Failures',ta.networkFailures,tb.networkFailures],['Auth Vulns',ta.authVulnerabilities,tb.authVulnerabilities],['Redundant',ta.redundantCalls,tb.redundantCalls],['Throughput',ta.throughput,tb.throughput],['Bills Passed',ta.billsPassed,tb.billsPassed],['Bills Failed',ta.billsFailed,tb.billsFailed]]
  );
}

/* ── Countdown ── */
function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownVal = 30;
  document.getElementById('countdown').textContent = '30s';
  countdownTimer = setInterval(() => {
    countdownVal--;
    if (countdownVal <= 0) countdownVal = 30;
    document.getElementById('countdown').textContent = countdownVal + 's';
  }, 1000);
}

function manualRefresh() {
  loadData();
  startCountdown();
}

/* ── Load Data ── */
async function loadData() {
  if (isFirstLoad) showLoadingSkeleton();
  try {
    const res = await fetch('/api/reports');
    const fresh = await res.json();
    const isNew = fresh.length > prevReportCount && prevReportCount > 0;
    const newCount = fresh.length - prevReportCount;
    allReports = fresh;
    document.getElementById('last-refresh').innerHTML =
      'Last refresh: <strong>' + new Date().toLocaleTimeString('en-IN') + '</strong> — <span style="color:#818cf8">' + allReports.length + '</span> report(s)';
    if (isNew) {
      const newest = fresh[0];
      const who = newest?.testerName || newest?.machineId || 'Unknown';
      const health = newest?.trend?.healthScore ?? '?';
      showToast('New Report Received', who + ' — Health: ' + health + '/100' + (newCount > 1 ? ' (+' + newCount + ' reports)' : ''), 'success');
      playBellSound();
      // flash the table
      const wrapper = document.querySelector('.table-wrapper');
      wrapper.classList.remove('flash');
      void wrapper.offsetWidth;
      wrapper.classList.add('flash');
    }
    prevReportCount = allReports.length;
    isFirstLoad = false;
    renderSummary();
    renderFleetCharts();
    renderMachines();
    renderTable();
    if (activeRowIdx >= 0) {
      const r = allReports[activeRowIdx];
      if (r) renderDrawerContent(r);
    }
  } catch(e) {
    document.getElementById('last-refresh').textContent = 'Error: ' + e.message;
    if (!isFirstLoad) showToast('Refresh Failed', e.message, 'error');
    isFirstLoad = false;
  }
}

/* ── Summary Cards ── */
function renderSummary() {
  if (!allReports.length) {
    document.getElementById('summary-cards').innerHTML = '<div class="empty-state"><div class="empty-icon">📡</div><div class="empty-text">No reports yet</div><div class="empty-hint">Run a test on any machine to see data here</div></div>';
    return;
  }
  const visible = machineFilter ? allReports.filter(r=>r.machineId===machineFilter) : allReports;
  const machines = new Set(allReports.map(r=>r.machineId)).size;
  const avgH = Math.round(visible.reduce((s,r)=>s+(r.trend?.healthScore||0),0)/visible.length);
  const totalReqs = visible.reduce((s,r)=>s+(r.trend?.totalRequests||0),0);
  const totalFail = visible.reduce((s,r)=>s+(r.trend?.failed||0),0);
  const totalVulns = visible.reduce((s,r)=>s+(r.trend?.authVulnerabilities||0),0);
  const avgP95 = Math.round(visible.reduce((s,r)=>s+(r.trend?.p95||0),0)/visible.length);
  const avgThroughput = (visible.reduce((s,r)=>s+(r.trend?.throughput||0),0)/visible.length).toFixed(1);
  const best = Math.max(...visible.map(r=>r.trend?.healthScore||0));
  const worst = Math.min(...visible.map(r=>r.trend?.healthScore||100));
  const cards = [
    {icon:'📊',val:allReports.length,label:'Total Reports',cls:'',suffix:''},
    {icon:'💻',val:machines,label:'Machines',cls:'',suffix:''},
    {icon:'💓',val:avgH,label:'Avg Health',cls:avgH>=75?'green':avgH>=50?'yellow':'red',suffix:''},
    {icon:'🏆',val:best,label:'Best Score',cls:'green',suffix:'',click:'drillDownBestScore()'},
    {icon:'⚠️',val:worst,label:'Worst Score',cls:worst<50?'red':'yellow',suffix:'',click:'drillDownWorstScore()'},
    {icon:'🌐',val:totalReqs,label:'Total Requests',cls:'',suffix:'',big:true},
    {icon:'❌',val:totalFail,label:'Total Failed',cls:totalFail>0?'red':'green',suffix:''},
    {icon:'⏱️',val:avgP95,label:'Avg P95',cls:avgP95>1000?'yellow':'green',suffix:'ms'},
    {icon:'🔒',val:totalVulns,label:'Auth Vulns',cls:totalVulns>0?'red':'green',suffix:'',click:'drillDownAuthVulns()'},
    {icon:'⚡',val:avgThroughput,label:'Throughput',cls:'',suffix:' r/s'},
  ];
  document.getElementById('summary-cards').innerHTML = cards.map((c,i) => \`
    <div class="card \${c.cls} stagger-in" style="animation-delay:\${i*0.04}s\${c.click?';cursor:pointer':''}" \${c.click?'onclick="'+c.click+'" title="Click to drill down"':''}>
      <div class="card-glow" style="background:\${{green:'#22c55e',red:'#ef4444',yellow:'#eab308','':'#6366f1'}[c.cls]}"></div>
      <div style="font-size:18px;margin-bottom:6px;opacity:0.7">\${c.icon}</div>
      <div class="value" data-count-to="\${c.val}" data-count-suffix="\${c.suffix}">\${c.big?c.val.toLocaleString():c.val}\${c.suffix}</div>
      <div class="label">\${c.label}\${c.click?'<span style="font-size:7px;margin-left:4px;opacity:0.5">▶</span>':''}</div>
    </div>
  \`).join('');
  animateCounters();
}

/* ── Machine Cards ── */
function renderMachines() {
  if (!allReports.length) { document.getElementById('machine-grid').innerHTML=''; return; }
  const map = new Map();
  for (const r of allReports) {
    if (!map.has(r.machineId)||r.timestamp>map.get(r.machineId).timestamp) map.set(r.machineId,r);
  }
  const machines = [...map.values()].sort((a,b)=>(a.trend?.healthScore||0)-(b.trend?.healthScore||0));
  document.getElementById('machine-grid').innerHTML = machines.map((r,idx) => {
    const t = r.trend||{}, sc = t.healthScore||0;
    const cnt = allReports.filter(x=>x.machineId===r.machineId).length;
    const isActive = machineFilter === r.machineId;
    // Gather recent health scores for sparkline
    const history = allReports.filter(x=>x.machineId===r.machineId).sort((a,b)=>a.timestamp-b.timestamp).slice(-10).map(x=>x.trend?.healthScore||0);
    const sparkHtml = miniSparkline(history, scoreColor(sc), 80, 24);
    return \`<div class="machine-card \${scoreBorderClass(sc)}\${isActive?' active-row':''} stagger-in" style="animation-delay:\${idx*0.06}s" onclick="filterMachine('\${r.machineId}')" title="Click to filter by this machine">
      <div style="display:flex;justify-content:space-between;align-items:flex-start">
        <div>
          <div class="machine-name">💻 \${esc(r.testerName||r.machineId)}\${isActive?'<span class="filter-active"></span>':''}</div>
          <div class="machine-meta" title="\${esc(r.machineId)}">\${r.platform||'—'} &nbsp;•&nbsp; \${fmtTime(r.timestamp)} &nbsp;•&nbsp; \${cnt} run(s)</div>
        </div>
        <div style="text-align:right">
          <div class="machine-score" style="color:\${scoreColor(sc)}">\${sc}</div>
          \${sparkHtml}
        </div>
      </div>
      <div class="machine-stats">
        <div class="mstat"><div class="mstat-val">\${t.totalRequests||0}</div><div class="mstat-lbl">Requests</div></div>
        <div class="mstat"><div class="mstat-val" style="color:\${(t.failed||0)>0?'#ef4444':'#22c55e'}">\${t.failed||0}</div><div class="mstat-lbl">Failed</div></div>
        <div class="mstat"><div class="mstat-val">\${fmt(t.avgDuration)}</div><div class="mstat-lbl">Avg Resp</div></div>
        <div class="mstat"><div class="mstat-val">\${fmt(t.p95)}</div><div class="mstat-lbl">P95</div></div>
        <div class="mstat"><div class="mstat-val" style="color:\${(t.authVulnerabilities||0)>0?'#ef4444':'#22c55e'}">\${t.authVulnerabilities||0}</div><div class="mstat-lbl">Auth Vuln</div></div>
        <div class="mstat"><div class="mstat-val">\${(t.successRate||0).toFixed(1)}%</div><div class="mstat-lbl">Success</div></div>
      </div>
      <div class="machine-progress"><div class="machine-progress-fill" style="width:\${sc}%;background:\${scoreColor(sc)}"></div></div>
    </div>\`;
  }).join('');
}

/* ── Table ── */
function renderTable(search) {
  let data = machineFilter ? allReports.filter(r=>r.machineId===machineFilter) : allReports;
  if (search) data = data.filter(r=>(r.testerName||r.machineId||'').toLowerCase().includes(search.toLowerCase()));
  if (!data.length) {
    document.getElementById('reports-body').innerHTML = '<tr><td colspan="14" class="empty-state" style="padding:30px"><div class="empty-icon">🔍</div><div class="empty-text">No reports match</div></td></tr>';
    return;
  }
  // Apply sorting
  if (sortCol) {
    data = [...data].sort((a,b) => {
      const va = getSortValue(a, sortCol), vb = getSortValue(b, sortCol);
      if (typeof va === 'string') return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      return sortDir === 'asc' ? va - vb : vb - va;
    });
  }
  document.getElementById('reports-body').innerHTML = data.map((r,i) => {
    const realIdx = allReports.indexOf(r);
    const t = r.trend||{}, sc = t.healthScore||0;
    const isActive = realIdx === activeRowIdx;
    const isNew = (Date.now() - (r.timestamp||0)) < 5 * 60 * 1000;
    const isChecked = compareSelection.includes(realIdx);
    const healthCls = sc>=80?'row-healthy':sc>=50?'row-warning':'row-danger';
    return \`<tr onclick="openReport(\${realIdx})" class="\${isActive?'active-row':''} \${healthCls} stagger-in" style="animation-delay:\${Math.min(i*0.02,0.4)}s">
      <td style="text-align:center" onclick="event.stopPropagation()"><input type="checkbox" class="cmp-cb" \${isChecked?'checked':''} onchange="toggleCompare(\${realIdx},event)" title="Select to compare"/></td>
      <td class="mono" style="font-size:11px;white-space:nowrap;color:#71717a">\${fmtTime(r.timestamp)}</td>
      <td style="font-weight:600" title="\${esc(r.machineId)}">\${esc(r.testerName||r.machineId||'—')}\${isNew?'<span class="badge-new">NEW</span>':''}</td>
      <td style="text-align:center"><div class="health-mini" style="justify-content:center"><span class="mono" style="font-weight:700;color:\${scoreColor(sc)}">\${sc}</span><div class="health-bar-bg"><div class="health-bar-fill" style="width:\${sc}%;background:\${scoreColor(sc)}"></div></div></div></td>
      <td class="mono" style="text-align:center">\${t.totalRequests||0}</td>
      <td style="text-align:center">\${badge(t.failed||0,0,10)}</td>
      <td class="mono" style="text-align:center">\${fmt(t.avgDuration)}</td>
      <td class="mono" style="text-align:center">\${fmt(t.p95)}</td>
      <td style="text-align:center">\${badge(t.slowCalls||0,5,20)}</td>
      <td style="text-align:center">\${badge(t.jsErrors||0,0,3)}</td>
      <td style="text-align:center">\${badge(t.authVulnerabilities||0,0,1)}</td>
      <td class="mono" style="text-align:center"><span style="color:#22c55e">\${t.billsPassed||0}✅</span> <span style="color:\${(t.billsFailed||0)>0?'#ef4444':'#71717a'}">\${t.billsFailed||0}❌</span></td>
      <td class="mono" style="text-align:center">\${(t.successRate||0).toFixed(1)}%</td>
      <td style="text-align:center;color:#818cf8;font-size:14px;cursor:pointer" title="View details">›</td>
    </tr>\`;
  }).join('');
}

function filterTable(val) { renderTable(val); }

function sortTable(col, thEl) {
  if (sortCol === col) { sortDir = sortDir === 'asc' ? 'desc' : 'asc'; }
  else { sortCol = col; sortDir = 'desc'; }
  // Update header classes
  document.querySelectorAll('th.sortable').forEach(th=>th.classList.remove('asc','desc'));
  if (thEl) thEl.classList.add(sortDir);
  renderTable(document.getElementById('search').value);
}

function getSortValue(r, col) {
  const t = r.trend||{};
  switch(col) {
    case 'time': return r.timestamp||0;
    case 'tester': return (r.testerName||r.machineId||'').toLowerCase();
    case 'health': return t.healthScore||0;
    case 'requests': return t.totalRequests||0;
    case 'failed': return t.failed||0;
    case 'avg': return t.avgDuration||0;
    case 'p95': return t.p95||0;
    case 'slow': return t.slowCalls||0;
    case 'jserr': return t.jsErrors||0;
    case 'auth': return t.authVulnerabilities||0;
    case 'success': return t.successRate||0;
    default: return 0;
  }
}

function filterMachine(id) {
  machineFilter = machineFilter===id ? null : id;
  renderSummary(); renderMachines(); renderTable();
}

/* ── Drawer ── */
function openReport(idx) {
  activeRowIdx = idx;
  activeTab = 'overview';
  const r = allReports[idx];
  const sc = r.trend?.healthScore||0;
  document.getElementById('drawer-title').innerHTML = '💻 ' + esc(r.testerName || r.machineId || 'Unknown') + ' <span style="font-size:12px;margin-left:8px;padding:3px 10px;border-radius:20px;background:'+scoreColor(sc)+'15;color:'+scoreColor(sc)+';font-weight:700;font-family:JetBrains Mono,monospace">' + sc + '/100</span>';
  document.getElementById('drawer-sub').innerHTML = fmtTime(r.timestamp) + ' &nbsp;·&nbsp; ' + esc(r.platform||'') + ' &nbsp;·&nbsp; <span style="color:#a1a1aa">' + (r.trend?.totalRequests||0) + ' requests</span>';
  document.querySelectorAll('.dtab').forEach((b,i)=>b.classList.toggle('active',i===0));
  renderDrawerContent(r);
  document.getElementById('overlay').classList.add('open');
  document.getElementById('drawer').classList.add('open');
  renderTable();
}

function closeDrawer() {
  activeRowIdx = -1;
  document.getElementById('overlay').classList.remove('open');
  document.getElementById('drawer').classList.remove('open');
  renderTable();
}

function switchTab(tab, btn) {
  activeTab = tab;
  document.querySelectorAll('.dtab').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  if (activeRowIdx>=0) renderDrawerContent(allReports[activeRowIdx]);
}

function renderDrawerContent(r) {
  const body = document.getElementById('drawer-body');
  const tabFns = {overview:tabOverview,endpoints:tabEndpoints,failures:tabFailures,auth:tabAuth,errors:tabErrors,waterfall:tabWaterfall,console:tabConsole,storage:tabStorage};
  const fn = tabFns[activeTab];
  if (!fn) return;
  body.innerHTML = '<div class="tab-fade-in">' + fn(r) + '</div>';
  // Render per-machine trend charts after Overview tab DOM is ready
  if (activeTab==='overview') renderMachineTrendCharts(r);
  // Animate waterfall bars after DOM update
  if (activeTab==='waterfall') setTimeout(()=>{body.querySelectorAll('.wf-row:not(.wf-header)').forEach((row,i)=>{row.classList.add('wf-animated');row.style.setProperty('animation-delay',i*0.03+'s');const bar=row.querySelector('.wf-bar-fill');if(bar)bar.style.animationDelay=i*0.04+'s';});},50);
  // Scroll to top
  body.scrollTop = 0;
}

/* ── Tab: Overview ── */
function tabOverview(r) {
  const t = r.trend||{}, sc = t.healthScore||0;
  const circ = 2*Math.PI*38;
  const dash = (sc/100)*circ;
  const col = scoreColor(sc);
  const regs = (t.regressions||[]);
  const regHtml = regs.length ? regs.map(reg=>\`<div class="err-item"><div class="err-msg">⚠️ \${esc(reg.metric)}: \${esc(String(reg.before))} → \${esc(String(reg.after))}</div></div>\`).join('') : '';

  const pages = (r.pageBreakdown||[]);
  const pageHtml = pages.length ? \`
    <div class="d-section">
      <div class="d-section-title">📄 Per-Page Breakdown</div>
      <table class="d-table"><thead><tr><th>Page</th><th>Calls</th><th>Avg</th><th>P95</th><th>Failed</th><th>Dupes</th></tr></thead>
      <tbody>\${pages.map(p=>\`<tr>
        <td class="mono" style="font-size:10px;color:#a1a1aa">\${esc(p.name||'/')}</td>
        <td class="mono">\${p.calls}</td><td class="mono">\${fmt(p.avg)}</td><td class="mono">\${fmt(p.p95)}</td>
        <td>\${p.failed>0?'<span style="color:#ef4444">'+p.failed+'</span>':'<span style="color:#22c55e">0</span>'}</td>
        <td>\${p.redundant>0?'<span style="color:#eab308">'+p.redundant+'</span>':'0'}</td>
      </tr>\`).join('')}</tbody></table>
    </div>\` : '';

  return \`
    <div class="tab-header">
      <div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Overview</div>
      <button class="export-btn" onclick="exportTabData('overview')">📥 Export CSV</button>
    </div>
    <div class="health-ring-wrap">
      <svg width="100" height="100" viewBox="0 0 100 100">
        <defs>
          <linearGradient id="healthGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" style="stop-color:\${scoreColor(Math.min(sc+20,100))};stop-opacity:1"/>
            <stop offset="100%" style="stop-color:\${col};stop-opacity:1"/>
          </linearGradient>
          <filter id="ringGlow"><feGaussianBlur stdDeviation="2" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        </defs>
        <circle cx="50" cy="50" r="42" fill="none" stroke="rgba(39,39,42,0.4)" stroke-width="8"/>
        <circle cx="50" cy="50" r="42" fill="none" stroke="url(#healthGrad)" stroke-width="8" stroke-linecap="round"
          stroke-dasharray="\${2*Math.PI*42}" class="health-ring-stroke" style="--ring-target:\${(1-sc/100)*2*Math.PI*42}" transform="rotate(-90 50 50)" filter="url(#ringGlow)"/>
        <text x="50" y="47" text-anchor="middle" fill="\${col}" font-size="24" font-weight="700" font-family="JetBrains Mono,monospace">\${sc}</text>
        <text x="50" y="62" text-anchor="middle" fill="#71717a" font-size="10" font-family="Inter,sans-serif">/100</text>
      </svg>
      <div style="flex:1">
        <div style="font-size:20px;font-weight:700;color:\${col};margin-bottom:8px">\${sc>=90?'A — Excellent':sc>=75?'B — Good':sc>=60?'C — Average':sc>=40?'D — Poor':'F — Critical'}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 16px">
          <div style="font-size:11px;color:#71717a">Success rate: <span class="mono" style="color:#d4d4d8">\${(t.successRate||0).toFixed(1)}%</span></div>
          <div style="font-size:11px;color:#71717a">Throughput: <span class="mono" style="color:#d4d4d8">\${t.throughput||0} req/s</span></div>
          <div style="font-size:11px;color:#71717a">Total data: <span class="mono" style="color:#d4d4d8">\${fmtBytes(t.totalSizeBytes)}</span></div>
          <div style="font-size:11px;color:#71717a">Duration: <span class="mono" style="color:#d4d4d8">\${fmt(t.avgDuration)}</span></div>
        </div>
      </div>
    </div>
    <div class="d-metric-grid">
      <div class="d-metric"><div class="d-metric-val">\${t.totalRequests||0}</div><div class="d-metric-lbl">Requests</div></div>
      <div class="d-metric"><div class="d-metric-val" style="color:\${(t.failed||0)>0?'#ef4444':'#22c55e'}">\${t.failed||0}</div><div class="d-metric-lbl">Failed</div></div>
      <div class="d-metric"><div class="d-metric-val">\${fmt(t.avgDuration)}</div><div class="d-metric-lbl">Avg Resp</div></div>
      <div class="d-metric"><div class="d-metric-val">\${fmt(t.p95)}</div><div class="d-metric-lbl">P95</div></div>
      <div class="d-metric"><div class="d-metric-val">\${fmt(t.p99)}</div><div class="d-metric-lbl">P99</div></div>
      <div class="d-metric"><div class="d-metric-val" style="color:\${(t.slowCalls||0)>5?'#eab308':'#22c55e'}">\${t.slowCalls||0}</div><div class="d-metric-lbl">Slow (>1s)</div></div>
      <div class="d-metric"><div class="d-metric-val" style="color:\${(t.jsErrors||0)>0?'#eab308':'#22c55e'}">\${t.jsErrors||0}</div><div class="d-metric-lbl">JS Errors</div></div>
      <div class="d-metric"><div class="d-metric-val" style="color:\${(t.networkFailures||0)>0?'#eab308':'#22c55e'}">\${t.networkFailures||0}</div><div class="d-metric-lbl">Net Failures</div></div>
      <div class="d-metric"><div class="d-metric-val" style="color:\${(t.redundantCalls||0)>0?'#eab308':'#22c55e'}">\${t.redundantCalls||0}</div><div class="d-metric-lbl">Redundant</div></div>
    </div>
    \${regHtml ? '<div class="d-section"><div class="d-section-title">⚠️ Regressions vs Last Session</div>'+regHtml+'</div>' : ''}
    \${buildRunDiff(r)}
    \${pageHtml}
    <div class="d-section">
      <div class="d-section-title">📈 Machine Trend — Last 20 Runs</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div id="mt-health" class="chart-panel" style="min-height:180px"></div>
        <div id="mt-p95" class="chart-panel" style="min-height:180px"></div>
      </div>
    </div>
  \`;
}

/* ── Tab: Endpoints ── */
function tabEndpoints(r) {
  const stats = r.endpointStats||[];
  if (!stats.length) return '<div class="no-data">No endpoint data. Run a newer test to populate.</div>';
  const slow = r.slowCalls||[];
  const slowHtml = slow.length ? \`
    <div class="d-section" style="margin-bottom:20px">
      <div class="d-section-title">🐢 Top Slowest Calls</div>
      <table class="d-table"><thead><tr><th>Duration</th><th>Method</th><th>Path</th><th>Status</th><th>Page</th></tr></thead>
      <tbody>\${slow.map(s=>\`<tr>
        <td class="mono" style="color:#ef4444;font-weight:700">\${fmt(s.duration)}</td>
        <td>\${methodBadge(s.method)}</td>
        <td class="mono" style="font-size:10px;color:#a1a1aa;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="\${esc(s.path)}">\${esc(s.path)}</td>
        <td>\${statusBadge(s.status)}</td>
        <td class="mono" style="font-size:10px;color:#71717a">\${esc(s.stepName||'')}</td>
      </tr>\`).join('')}</tbody></table>
    </div>\` : '';
  return \`
    <div class="tab-header">
      <div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Endpoints</div>
      <button class="export-btn" onclick="exportTabData('endpoints')">📥 Export CSV</button>
    </div>
    \${slowHtml}
    <div class="d-section">
      <div class="d-section-title">📊 All Endpoints (sorted by avg response time)</div>
      <table class="d-table"><thead><tr><th>Method</th><th>Path</th><th>Calls</th><th>Avg</th><th>P95</th><th>Fails</th><th>Size</th><th>Grade</th></tr></thead>
      <tbody>\${stats.map(s=>\`<tr style="\${s.failures>0?'background:rgba(239,68,68,0.04)':''}">
        <td>\${methodBadge(s.method)}</td>
        <td class="mono" style="font-size:10px;color:#a1a1aa;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="\${esc(s.path)}">\${esc(s.path)}</td>
        <td class="mono">\${s.count}\${s.redundantCount>0?'<span style="color:#eab308;font-size:9px"> +'+s.redundantCount+'dup</span>':''}</td>
        <td class="mono">\${fmt(s.avg)}</td>
        <td class="mono">\${fmt(s.p95)}</td>
        <td>\${s.failures>0?'<span style="color:#ef4444;font-weight:700">'+s.failures+'</span>':'<span style="color:#22c55e">0</span>'}</td>
        <td class="mono" style="font-size:10px">\${fmtBytes(s.totalSize)}</td>
        <td>\${gradeLabel(s.avg)}</td>
      </tr>\`).join('')}</tbody></table>
    </div>
  \`;
}

/* ── Tab: Failures (deduplicated by endpoint) ── */
function tabFailures(r) {
  const fails = r.failedCalls||[];
  if (!fails.length) return '<div class="tab-header"><div class="d-section-title">Failures</div><button class="export-btn" onclick="exportTabData(&quot;failures&quot;)">📥 Export CSV</button></div><div class="alert-green">✅ No failed API calls recorded in this session.</div>';

  // Group by method+path to eliminate duplicates
  const groups = {};
  fails.forEach(f => {
    const key = (f.method||'GET') + ' ' + (f.path||'/');
    if (!groups[key]) groups[key] = { method: f.method, path: f.path, items: [] };
    groups[key].items.push(f);
  });
  const groupList = Object.values(groups).sort((a,b) => b.items.length - a.items.length);

  return \`
    <div class="tab-header">
      <div class="d-section-title" style="margin-bottom:0;border-bottom:none;padding-bottom:0">❌ \${fails.length} Failed Call(s) across \${groupList.length} unique endpoint(s)</div>
      <button class="export-btn" onclick="exportTabData('failures')">📥 Export CSV</button>
    </div>
    \${groupList.map((g, gi)=>\`
      <div class="dedup-group">
        <div class="dedup-header" onclick="toggleGroup('fg-\${gi}')">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0">
            \${methodBadge(g.method)}
            <span class="mono" style="font-size:10px;color:#a1a1aa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="\${esc(g.path)}">\${esc(g.path)}</span>
            \${g.items.length > 1 ? '<span class="dup-count">' + g.items.length + 'x</span>' : ''}
          </div>
          <div style="display:flex;gap:10px;align-items:center">
            <span style="color:#71717a;font-size:10px">Actions: \${[...new Set(g.items.map(f=>f.stepName).filter(Boolean))].map(s=>'<span class="action-tag">▸ '+esc(s)+'</span>').join(' ') || '<span style="color:#52525b">—</span>'}</span>
            <span style="color:#71717a;font-size:14px" id="fg-\${gi}-arrow">▼</span>
          </div>
        </div>
        <div class="dedup-children" id="fg-\${gi}">
          \${g.items.map((f,fi)=>\`
            <div class="dedup-child">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  \${statusBadge(f.status)}
                  <span class="mono" style="color:#ef4444;font-size:11px;font-weight:700">\${fmt(f.duration)}</span>
                  \${f.stepName ? '<span class="action-tag">▸ During: '+esc(f.stepName)+'</span>' : ''}
                </div>
                <span class="mono" style="font-size:10px;color:#52525b">\${fmtTime(f.timestamp)}</span>
              </div>
              <div class="payload-area">
                <div>
                  <div class="payload-lbl">Request Payload</div>
                  <div class="payload-box">\${esc(f.requestPayload)||'(empty)'}</div>
                </div>
                <div>
                  <div class="payload-lbl">Response Body</div>
                  <div class="payload-box" style="color:#fca5a5">\${esc(f.responsePayload)||'(empty)'}</div>
                </div>
              </div>
            </div>
          \`).join('')}
        </div>
      </div>
    \`).join('')}
  \`;
}

/* ── Tab: Auth ── */
function tabAuth(r) {
  const vulns = r.vulnerableApis||[];
  const t = r.trend||{};
  if (!vulns.length) return \`
    <div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Auth Vulnerabilities</div><button class="export-btn" onclick="exportTabData('auth')">📥 Export CSV</button></div>
    <div class="alert-green" style="margin-bottom:16px">✅ No vulnerable endpoints found. All authenticated APIs properly reject unauthenticated requests.</div>
    <div style="font-size:12px;color:#71717a">Auth vulnerabilities tested: \${t.authVulnerabilities||0} &nbsp;•&nbsp; Total APIs validated: \${(r.endpointStats||[]).length}</div>
  \`;
  return \`
    <div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Auth Vulnerabilities</div><button class="export-btn" onclick="exportTabData('auth')">📥 Export CSV</button></div>
    <div class="alert-red" style="margin-bottom:16px">⚠️ \${vulns.length} endpoint(s) returned HTTP 200 <strong>without authentication</strong> — potential security risk.</div>
    <table class="d-table"><thead><tr><th>Method</th><th>Path</th><th>Frontend Auth</th><th>Backend (no auth)</th></tr></thead>
    <tbody>\${vulns.map(v=>\`<tr style="background:rgba(239,68,68,0.05)">
      <td>\${methodBadge(v.method)}</td>
      <td class="mono" style="font-size:10px;color:#fca5a5">\${esc(v.path)}</td>
      <td><span class="badge badge-yellow">\${esc(v.frontendAuthType||'Bearer')}</span></td>
      <td>\${statusBadge(v.backendNoAuthStatus||200)}</td>
    </tr>\`).join('')}</tbody></table>
  \`;
}

/* ── Tab: Errors (deduplicated) ── */
function tabErrors(r) {
  const jsErrs = r.jsErrorsList||[];
  const netFails = r.networkFailuresList||[];
  if (!jsErrs.length && !netFails.length) return '<div class="tab-header"><div class="d-section-title">Errors</div><button class="export-btn" onclick="exportTabData(&quot;errors&quot;)">📥 Export CSV</button></div><div class="alert-green">✅ No JS errors or network failures recorded in this session.</div>';

  // Deduplicate JS errors by message
  const jsGroups = {};
  jsErrs.forEach(e => {
    const key = (e.message||'').trim();
    if (!jsGroups[key]) jsGroups[key] = { message: e.message, count: 0, steps: [] };
    jsGroups[key].count++;
    if (e.stepName && !jsGroups[key].steps.includes(e.stepName)) jsGroups[key].steps.push(e.stepName);
  });
  const jsGroupList = Object.values(jsGroups).sort((a,b) => b.count - a.count);

  // Deduplicate network failures by method+path
  const netGroups = {};
  netFails.forEach(f => {
    const key = (f.method||'') + ' ' + (f.path||'');
    if (!netGroups[key]) netGroups[key] = { method: f.method, path: f.path, errorText: f.errorText, count: 0, steps: [] };
    netGroups[key].count++;
    if (f.stepName && !netGroups[key].steps.includes(f.stepName)) netGroups[key].steps.push(f.stepName);
  });
  const netGroupList = Object.values(netGroups).sort((a,b) => b.count - a.count);

  const jsHtml = jsGroupList.length ? \`
    <div class="d-section">
      <div class="d-section-title">🐛 JS Errors — \${jsErrs.length} total, \${jsGroupList.length} unique</div>
      \${jsGroupList.map(e=>\`<div class="err-item">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
          <div class="err-msg">\${esc(e.message)}</div>
          \${e.count > 1 ? '<span class="dup-count">'+e.count+'x</span>' : ''}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
          \${e.steps.length ? e.steps.map(s=>'<span class="action-tag">▸ During: '+esc(s)+'</span>').join('') : '<span class="err-step" style="color:#52525b">No step info</span>'}
        </div>
      </div>\`).join('')}
    </div>\` : '';

  const netHtml = netGroupList.length ? \`
    <div class="d-section">
      <div class="d-section-title">🌐 Network Failures — \${netFails.length} total, \${netGroupList.length} unique</div>
      \${netGroupList.map(f=>\`<div class="net-item">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div style="display:flex;gap:8px;align-items:center">\${methodBadge(f.method)} <span class="mono" style="font-size:10px;color:#a1a1aa">\${esc(f.path)}</span></div>
          \${f.count > 1 ? '<span class="dup-count">'+f.count+'x</span>' : ''}
        </div>
        <div style="color:#fca5a5;font-size:11px;margin-top:4px">\${esc(f.errorText)}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
          \${f.steps.length ? f.steps.map(s=>'<span class="action-tag">▸ During: '+esc(s)+'</span>').join('') : ''}
        </div>
      </div>\`).join('')}
    </div>\` : '';

  return \`<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Errors & Failures</div><button class="export-btn" onclick="exportTabData('errors')">📥 Export CSV</button></div>\` + jsHtml + netHtml;
}

/* ── SVG Line Chart Renderer (used by per-machine trends) ── */
function renderSvgLineChart(containerId, data, label, color, yFmt) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!data || data.length < 2) { el.innerHTML = '<div class="chart-title">'+label+'</div><div class="empty-state" style="padding:20px"><div class="empty-icon" style="font-size:24px">📊</div><div class="empty-hint">Need 2+ data points</div></div>'; return; }
  const W = el.offsetWidth - 40 || 300, H = 150, PAD = {t:10,r:10,b:30,l:50};
  const plotW = W-PAD.l-PAD.r, plotH = H-PAD.t-PAD.b;
  const minY = Math.min(...data.map(d=>d.y));
  const maxY = Math.max(...data.map(d=>d.y));
  const rangeY = maxY-minY||1;
  const points = data.map((d,i)=>{
    const x = PAD.l+(i/(data.length-1||1))*plotW;
    const y = PAD.t+plotH-((d.y-minY)/rangeY)*plotH;
    return {x,y,d};
  });
  const polyline = points.map(p=>p.x.toFixed(1)+','+p.y.toFixed(1)).join(' ');
  const area = PAD.l+','+(PAD.t+plotH)+' '+polyline+' '+points[points.length-1].x.toFixed(1)+','+(PAD.t+plotH);
  const circles = points.map(p=>'<circle cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="3" fill="'+color+'" opacity="0.9"><title>'+esc(p.d.x)+': '+yFmt(p.d.y)+'</title></circle>').join('');
  const yTicks = [minY,minY+rangeY/2,maxY].map(v=>{
    const y = PAD.t+plotH-((v-minY)/rangeY)*plotH;
    return '<text x="'+(PAD.l-6)+'" y="'+(y+4)+'" text-anchor="end" fill="#3f3f46" font-size="9" font-family="JetBrains Mono,monospace">'+yFmt(v)+'</text><line x1="'+PAD.l+'" y1="'+y+'" x2="'+(W-PAD.r)+'" y2="'+y+'" stroke="#1a1a1e" stroke-width="0.5"/>';
  }).join('');
  const step = Math.max(1,Math.floor(data.length/5));
  const xLabels = data.map((d,i)=>{if(i%step!==0&&i!==data.length-1)return '';const p=points[i];return '<text x="'+p.x.toFixed(1)+'" y="'+(H-4)+'" text-anchor="middle" fill="#3f3f46" font-size="8" font-family="JetBrains Mono,monospace">'+esc(d.x)+'</text>';}).join('');
  el.innerHTML = '<div class="chart-title">'+label+'</div><svg width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'"><defs><linearGradient id="grad-'+containerId+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="'+color+'" stop-opacity="0.15"/><stop offset="100%" stop-color="'+color+'" stop-opacity="0.01"/></linearGradient></defs><polygon points="'+area+'" fill="url(#grad-'+containerId+')"/><polyline points="'+polyline+'" fill="none" stroke="'+color+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>'+circles+yTicks+xLabels+'</svg>';
}

/* ── Fleet Trend Tiles (main dashboard) ── */
function renderFleetCharts() {
  const strip = document.getElementById('fleet-strip');
  if (!strip) return;
  if (allReports.length < 2) { strip.style.display='none'; return; }
  strip.style.display='';
  // Cumulative aggregates across ALL visible reports
  const all = allReports;
  const n = all.length;
  const sumFailed = all.reduce((s,r)=>s+(r.trend?.failed||0),0);
  const sumRequests = all.reduce((s,r)=>s+(r.trend?.totalRequests||0),0);
  const avgHealth = Math.round(all.reduce((s,r)=>s+(r.trend?.healthScore||0),0)/n);
  const avgP95 = Math.round(all.reduce((s,r)=>s+(r.trend?.p95||0),0)/n);
  const avgTput = all.reduce((s,r)=>s+(r.trend?.throughput||0),0)/n;
  // Mini bar chart from last 20 reports (oldest-first)
  const recent = all.slice(0,20).reverse();
  const maxHealth = Math.max(...recent.map(r=>r.trend?.healthScore||0),1);
  const maxP95 = Math.max(...recent.map(r=>r.trend?.p95||0),1);
  const maxFailed = Math.max(...recent.map(r=>r.trend?.failed||0),1);
  const maxTput = Math.max(...recent.map(r=>r.trend?.throughput||0),0.1);
  // Delta: first half vs second half of all reports
  const half = Math.floor(n/2);
  const older = all.slice(half);
  const newer = all.slice(0, half);
  const oN = older.length||1, nN = newer.length||1;
  function avg(arr, key) { return arr.reduce((s,r)=>s+(r.trend?.[key]||0),0)/arr.length; }
  function sum(arr, key) { return arr.reduce((s,r)=>s+(r.trend?.[key]||0),0); }
  function mkDelta(curr, prev, inverse) {
    const d = curr - prev;
    const pct = prev!==0 ? Math.abs(Math.round(d/prev*100)) : 0;
    if (d===0||pct===0) return '<span class="fleet-tile-delta" style="background:#27272a;color:#52525b">— 0%</span>';
    const good = inverse ? d<0 : d>0;
    const bg = good ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)';
    const fg = good ? '#22c55e' : '#ef4444';
    const arrow = d>0 ? '▲' : '▼';
    return '<span class="fleet-tile-delta" style="background:'+bg+';color:'+fg+'">'+arrow+' '+pct+'%</span>';
  }
  const tiles = [
    {label:'AVG HEALTH SCORE', val:avgHealth, suffix:'<span style="font-size:11px;color:#52525b;margin-left:4px">/ '+n+' runs</span>', color:'#22c55e',
     delta:mkDelta(avg(newer,'healthScore'), avg(older,'healthScore'), false),
     bars:recent.map(r=>({h:(r.trend?.healthScore||0)/maxHealth*100, c:'#22c55e'})), range:[0,maxHealth], click:null},
    {label:'AVG P95 LATENCY', val:fmt(avgP95), suffix:'<span style="font-size:11px;color:#52525b;margin-left:4px">avg</span>', color:'#6366f1',
     delta:mkDelta(avg(newer,'p95'), avg(older,'p95'), true),
     bars:recent.map(r=>({h:(r.trend?.p95||0)/maxP95*100, c:'#6366f1'})), range:['0ms',fmt(maxP95)], click:null},
    {label:'TOTAL FAILED CALLS', val:sumFailed, suffix:'<span style="font-size:11px;color:#52525b;margin-left:4px">/ '+sumRequests+' reqs</span>', color:'#ef4444',
     delta:mkDelta(sum(newer,'failed'), sum(older,'failed'), true),
     bars:recent.map(r=>({h:(r.trend?.failed||0)/maxFailed*100, c:'#ef4444'})), range:[0,maxFailed], click:'showFailedDrillDown()'},
    {label:'AVG THROUGHPUT', val:avgTput.toFixed(1)+'/s', suffix:'<span style="font-size:11px;color:#52525b;margin-left:4px">avg</span>', color:'#a855f7',
     delta:mkDelta(avg(newer,'throughput'), avg(older,'throughput'), false),
     bars:recent.map(r=>({h:(r.trend?.throughput||0)/maxTput*100, c:'#a855f7'})), range:['0/s',maxTput.toFixed(1)+'/s'], click:null},
  ];
  strip.innerHTML = tiles.map(t=>{
    const barsHtml = t.bars.map((b,i)=>{
      const isLast = i===t.bars.length-1;
      const opacity = isLast ? 0.9 : 0.3+0.4*(i/t.bars.length);
      return '<div class="fleet-tile-bar" style="height:'+Math.max(4,b.h)+'%;background:'+b.c+';opacity:'+opacity.toFixed(2)+'"></div>';
    }).join('');
    const clickAttr = t.click ? ' onclick="'+t.click+'" style="cursor:pointer" title="Click to drill down"' : '';
    return '<div class="fleet-tile"'+clickAttr+'>'
      +'<div class="fleet-tile-lbl">'+esc(t.label)+(t.click?'<span style="margin-left:6px;font-size:8px;color:#ef4444;opacity:0.7">▶ DRILL DOWN</span>':'')+'</div>'
      +'<div class="fleet-tile-head"><div class="fleet-tile-val" style="color:'+t.color+'">'+t.val+'</div>'+(t.suffix||'')+t.delta+'</div>'
      +'<div class="fleet-tile-bars">'+barsHtml+'</div>'
      +'<div class="fleet-tile-range"><span>'+t.range[0]+'</span><span>'+t.range[1]+'</span></div>'
      +'</div>';
  }).join('');
}

/* ── Failed Calls Drill-Down Modal ── */
function closeDrillDown() { var el=document.getElementById('drilldown-overlay'); if(el) el.style.display='none'; }
function drillDownOpen(idx) { closeDrillDown(); openReport(idx); }
function showFailedDrillDown() {
  const reportsWithFails = allReports.filter(r=>(r.trend?.failed||0)>0).sort((a,b)=>(b.trend?.failed||0)-(a.trend?.failed||0));
  const totalFailed = reportsWithFails.reduce((s,r)=>s+(r.trend?.failed||0),0);
  const totalReqs = allReports.reduce((s,r)=>s+(r.trend?.totalRequests||0),0);
  const failRate = totalReqs>0?(totalFailed/totalReqs*100).toFixed(1):'0';
  const rateColor = parseFloat(failRate)>5?'#ef4444':'#eab308';
  let html = '<div style="padding:24px;max-height:80vh;overflow-y:auto">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">'
    +'<h3 style="color:#fafafa;font-size:16px;margin:0">🔍 Failed Calls Breakdown</h3>'
    +'<div style="display:flex;gap:8px;align-items:center"><button onclick="exportFailedCallsCSV()" style="background:rgba(99,102,241,0.1);border:1px solid rgba(99,102,241,0.3);color:#818cf8;font-size:10px;padding:4px 10px;border-radius:6px;cursor:pointer;font-family:inherit" onmouseover="this.style.background=&quot;rgba(99,102,241,0.2)&quot;" onmouseout="this.style.background=&quot;rgba(99,102,241,0.1)&quot;">📥 Export CSV</button><button onclick="closeDrillDown()" style="background:none;border:none;color:#71717a;font-size:20px;cursor:pointer">✕</button></div></div>'
    +'<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:16px">'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:#ef4444;font-family:JetBrains Mono,monospace">'+totalFailed+'</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Total Failed</div></div>'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+totalReqs+'</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Total Requests</div></div>'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:'+rateColor+';font-family:JetBrains Mono,monospace">'+failRate+'%</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Failure Rate</div></div></div>';
  if (reportsWithFails.length===0) {
    html += '<div style="text-align:center;color:#52525b;padding:20px">No failed calls across any reports.</div>';
  } else {
    html += '<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>'
      +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Time</th>'
      +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Tester</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Failed</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Total Reqs</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Fail %</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Health</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Action</th>'
      +'</tr></thead><tbody>';
    reportsWithFails.slice(0,30).forEach((r,i)=>{
      const t = r.trend||{};
      const failPct = t.totalRequests>0?((t.failed/t.totalRequests)*100).toFixed(1):'0';
      const idx = allReports.indexOf(r);
      html += '<tr style="border-bottom:1px solid #111113;'+(i%2===0?'background:#050506;':'')+'cursor:pointer" onclick="drillDownOpen('+idx+')">'
        +'<td style="padding:8px 10px;color:#71717a;font-family:JetBrains Mono,monospace;font-size:10px;white-space:nowrap">'+fmtTime(r.timestamp)+'</td>'
        +'<td style="padding:8px 10px;color:#a1a1aa;font-weight:600">'+esc(r.testerName||r.machineId||'—')+'</td>'
        +'<td style="padding:8px 10px;text-align:center;font-family:JetBrains Mono,monospace"><span style="background:rgba(239,68,68,0.15);color:#ef4444;padding:2px 8px;border-radius:6px;font-weight:700">'+(t.failed||0)+'</span></td>'
        +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+(t.totalRequests||0)+'</td>'
        +'<td style="padding:8px 10px;text-align:center;color:'+(parseFloat(failPct)>5?'#ef4444':'#eab308')+';font-family:JetBrains Mono,monospace;font-weight:600">'+failPct+'%</td>'
        +'<td style="padding:8px 10px;text-align:center"><span style="color:'+scoreColor(t.healthScore||0)+';font-weight:700;font-family:JetBrains Mono,monospace">'+(t.healthScore||0)+'</span></td>'
        +'<td style="padding:8px 10px;text-align:center"><span style="color:#818cf8;font-size:10px;cursor:pointer" title="Open report">View ›</span></td>'
        +'</tr>';
    });
    html += '</tbody></table>';
    if (reportsWithFails.length>30) html += '<div style="color:#52525b;font-size:10px;text-align:center;margin-top:8px">Showing top 30 of '+reportsWithFails.length+' reports with failures</div>';
  }
  html += '</div>';
  let overlay = document.getElementById('drilldown-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'drilldown-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.8);z-index:9999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px)';
    overlay.onclick = function(e){ if(e.target===overlay) overlay.style.display='none'; };
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = '<div style="background:#09090b;border:1px solid #1a1a1e;border-radius:16px;width:90%;max-width:800px;max-height:85vh;overflow:hidden">'+html+'</div>';
  overlay.style.display = 'flex';
}

/* ── Export Failed Calls CSV ── */
function exportFailedCallsCSV() {
  const rows = [['Time','Tester','Machine','Failed','Total Requests','Fail %','Health Score','Avg Duration (ms)','P95 (ms)']];
  const sorted = allReports.filter(r=>(r.trend?.failed||0)>0).sort((a,b)=>(b.trend?.failed||0)-(a.trend?.failed||0));
  sorted.forEach(r=>{
    const t = r.trend||{};
    const failPct = t.totalRequests>0?((t.failed/t.totalRequests)*100).toFixed(1):'0';
    rows.push([
      new Date(r.timestamp).toLocaleString('en-IN'),
      r.testerName||'—',
      r.machineId||'—',
      t.failed||0,
      t.totalRequests||0,
      failPct+'%',
      t.healthScore||0,
      Math.round(t.avgDuration||0),
      Math.round(t.p95||0)
    ]);
  });
  rows.push([]);
  rows.push(['Summary']);
  rows.push(['Total Reports', allReports.length]);
  rows.push(['Reports With Failures', sorted.length]);
  rows.push(['Total Failed Calls', sorted.reduce((s,r)=>s+(r.trend?.failed||0),0)]);
  rows.push(['Total Requests', allReports.reduce((s,r)=>s+(r.trend?.totalRequests||0),0)]);
  const csv = '\\uFEFF' + rows.map(r=>r.map(c=>'"'+String(c).replace(/"/g,'""')+'"').join(',')).join('\\r\\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'failed-calls-report-'+new Date().toISOString().slice(0,10)+'.csv';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(function(){ document.body.removeChild(a); URL.revokeObjectURL(a.href); }, 1000);
}

/* ── Best Score Drill-Down ── */
function drillDownBestScore() {
  var best = -1, bestIdx = -1;
  allReports.forEach(function(r,i){ var s=r.trend?.healthScore||0; if(s>best){best=s;bestIdx=i;} });
  if (bestIdx<0) return;
  var matches = allReports.filter(function(r){return (r.trend?.healthScore||0)===best;});
  if (matches.length===1) { openReport(bestIdx); return; }
  var html = '<div style="padding:24px;max-height:80vh;overflow-y:auto">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">'
    +'<h3 style="color:#fafafa;font-size:16px;margin:0">🏆 Best Score — '+best+'</h3>'
    +'<button onclick="closeDrillDown()" style="background:none;border:none;color:#71717a;font-size:20px;cursor:pointer">✕</button></div>'
    +'<div style="color:#52525b;font-size:11px;margin-bottom:12px">'+matches.length+' reports share the highest health score</div>'
    +'<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>'
    +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Time</th>'
    +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Tester</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Health</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Requests</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Failed</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">P95</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Action</th>'
    +'</tr></thead><tbody>';
  matches.forEach(function(r,i){
    var t=r.trend||{}, idx=allReports.indexOf(r);
    html+='<tr style="border-bottom:1px solid #111113;'+(i%2===0?'background:#050506;':'')+'cursor:pointer" onclick="drillDownOpen('+idx+')">'
      +'<td style="padding:8px 10px;color:#71717a;font-family:JetBrains Mono,monospace;font-size:10px;white-space:nowrap">'+fmtTime(r.timestamp)+'</td>'
      +'<td style="padding:8px 10px;color:#a1a1aa;font-weight:600">'+esc(r.testerName||r.machineId||'—')+'</td>'
      +'<td style="padding:8px 10px;text-align:center"><span style="color:#22c55e;font-weight:700;font-family:JetBrains Mono,monospace">'+(t.healthScore||0)+'</span></td>'
      +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+(t.totalRequests||0)+'</td>'
      +'<td style="padding:8px 10px;text-align:center;font-family:JetBrains Mono,monospace"><span style="color:'+(t.failed>0?'#ef4444':'#22c55e')+'">'+(t.failed||0)+'</span></td>'
      +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+Math.round(t.p95||0)+'ms</td>'
      +'<td style="padding:8px 10px;text-align:center"><span style="color:#818cf8;font-size:10px;cursor:pointer">View ›</span></td>'
      +'</tr>';
  });
  html+='</tbody></table></div>';
  showDrillOverlay(html);
}

/* ── Worst Score Drill-Down ── */
function drillDownWorstScore() {
  var worst = 999, worstIdx = -1;
  allReports.forEach(function(r,i){ var s=r.trend?.healthScore||100; if(s<worst){worst=s;worstIdx=i;} });
  if (worstIdx<0) return;
  var matches = allReports.filter(function(r){return (r.trend?.healthScore||100)===worst;});
  if (matches.length===1) { openReport(worstIdx); return; }
  var html = '<div style="padding:24px;max-height:80vh;overflow-y:auto">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">'
    +'<h3 style="color:#fafafa;font-size:16px;margin:0">⚠️ Worst Score — '+worst+'</h3>'
    +'<button onclick="closeDrillDown()" style="background:none;border:none;color:#71717a;font-size:20px;cursor:pointer">✕</button></div>'
    +'<div style="color:#52525b;font-size:11px;margin-bottom:12px">'+matches.length+' reports share the lowest health score</div>'
    +'<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>'
    +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Time</th>'
    +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Tester</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Health</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Requests</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Failed</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">P95</th>'
    +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Action</th>'
    +'</tr></thead><tbody>';
  matches.forEach(function(r,i){
    var t=r.trend||{}, idx=allReports.indexOf(r);
    html+='<tr style="border-bottom:1px solid #111113;'+(i%2===0?'background:#050506;':'')+'cursor:pointer" onclick="drillDownOpen('+idx+')">'
      +'<td style="padding:8px 10px;color:#71717a;font-family:JetBrains Mono,monospace;font-size:10px;white-space:nowrap">'+fmtTime(r.timestamp)+'</td>'
      +'<td style="padding:8px 10px;color:#a1a1aa;font-weight:600">'+esc(r.testerName||r.machineId||'—')+'</td>'
      +'<td style="padding:8px 10px;text-align:center"><span style="color:#ef4444;font-weight:700;font-family:JetBrains Mono,monospace">'+(t.healthScore||0)+'</span></td>'
      +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+(t.totalRequests||0)+'</td>'
      +'<td style="padding:8px 10px;text-align:center;font-family:JetBrains Mono,monospace"><span style="color:'+(t.failed>0?'#ef4444':'#22c55e')+'">'+(t.failed||0)+'</span></td>'
      +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+Math.round(t.p95||0)+'ms</td>'
      +'<td style="padding:8px 10px;text-align:center"><span style="color:#818cf8;font-size:10px;cursor:pointer">View ›</span></td>'
      +'</tr>';
  });
  html+='</tbody></table></div>';
  showDrillOverlay(html);
}

/* ── Auth Vulns Drill-Down ── */
function drillDownAuthVulns() {
  var reportsWithVulns = allReports.filter(function(r){return (r.trend?.authVulnerabilities||0)>0;}).sort(function(a,b){return (b.trend?.authVulnerabilities||0)-(a.trend?.authVulnerabilities||0);});
  var totalVulns = reportsWithVulns.reduce(function(s,r){return s+(r.trend?.authVulnerabilities||0);},0);
  var html = '<div style="padding:24px;max-height:80vh;overflow-y:auto">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">'
    +'<h3 style="color:#fafafa;font-size:16px;margin:0">🔒 Auth Vulnerabilities Breakdown</h3>'
    +'<button onclick="closeDrillDown()" style="background:none;border:none;color:#71717a;font-size:20px;cursor:pointer">✕</button></div>'
    +'<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:16px">'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:#ef4444;font-family:JetBrains Mono,monospace">'+totalVulns+'</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Total Vulns</div></div>'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:#eab308;font-family:JetBrains Mono,monospace">'+reportsWithVulns.length+'</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Affected Runs</div></div>'
    +'<div style="background:#0a0a0a;border:1px solid #1a1a1e;border-radius:10px;padding:12px;text-align:center"><div style="font-size:20px;font-weight:800;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+allReports.length+'</div><div style="font-size:9px;color:#52525b;text-transform:uppercase;margin-top:4px">Total Runs</div></div></div>';
  if (reportsWithVulns.length===0) {
    html+='<div style="text-align:center;color:#22c55e;padding:20px">✓ No auth vulnerabilities detected across any reports.</div>';
  } else {
    html+='<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>'
      +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Time</th>'
      +'<th style="text-align:left;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Tester</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Auth Vulns</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Health</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Requests</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Failed</th>'
      +'<th style="text-align:center;padding:8px 10px;color:#52525b;font-size:9px;text-transform:uppercase;border-bottom:1px solid #1a1a1e">Action</th>'
      +'</tr></thead><tbody>';
    reportsWithVulns.slice(0,30).forEach(function(r,i){
      var t=r.trend||{}, idx=allReports.indexOf(r);
      html+='<tr style="border-bottom:1px solid #111113;'+(i%2===0?'background:#050506;':'')+'cursor:pointer" onclick="drillDownOpen('+idx+')">'
        +'<td style="padding:8px 10px;color:#71717a;font-family:JetBrains Mono,monospace;font-size:10px;white-space:nowrap">'+fmtTime(r.timestamp)+'</td>'
        +'<td style="padding:8px 10px;color:#a1a1aa;font-weight:600">'+esc(r.testerName||r.machineId||'—')+'</td>'
        +'<td style="padding:8px 10px;text-align:center;font-family:JetBrains Mono,monospace"><span style="background:rgba(239,68,68,0.15);color:#ef4444;padding:2px 8px;border-radius:6px;font-weight:700">'+(t.authVulnerabilities||0)+'</span></td>'
        +'<td style="padding:8px 10px;text-align:center"><span style="color:'+scoreColor(t.healthScore||0)+';font-weight:700;font-family:JetBrains Mono,monospace">'+(t.healthScore||0)+'</span></td>'
        +'<td style="padding:8px 10px;text-align:center;color:#a1a1aa;font-family:JetBrains Mono,monospace">'+(t.totalRequests||0)+'</td>'
        +'<td style="padding:8px 10px;text-align:center;font-family:JetBrains Mono,monospace"><span style="color:'+(t.failed>0?'#ef4444':'#22c55e')+'">'+(t.failed||0)+'</span></td>'
        +'<td style="padding:8px 10px;text-align:center"><span style="color:#818cf8;font-size:10px;cursor:pointer">View ›</span></td>'
        +'</tr>';
    });
    html+='</tbody></table>';
    if (reportsWithVulns.length>30) html+='<div style="color:#52525b;font-size:10px;text-align:center;margin-top:8px">Showing top 30 of '+reportsWithVulns.length+' reports with vulnerabilities</div>';
  }
  html+='</div>';
  showDrillOverlay(html);
}

/* ── Shared Drill-Down Overlay Helper ── */
function showDrillOverlay(html) {
  var overlay = document.getElementById('drilldown-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'drilldown-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.8);z-index:9999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px)';
    overlay.onclick = function(e){ if(e.target===overlay) overlay.style.display='none'; };
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = '<div style="background:#09090b;border:1px solid #1a1a1e;border-radius:16px;width:90%;max-width:800px;max-height:85vh;overflow:hidden">'+html+'</div>';
  overlay.style.display = 'flex';
}

/* ── Per-Machine Trend Charts (drawn after tabOverview DOM is set) ── */
function renderMachineTrendCharts(r) {
  const machineData = allReports.filter(x=>x.machineId===r.machineId).sort((a,b)=>a.timestamp-b.timestamp).slice(-20);
  if (machineData.length < 2) return;
  const mkLabel = ts => new Date(ts).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});
  setTimeout(()=>{
    renderSvgLineChart('mt-health',machineData.map(x=>({x:mkLabel(x.timestamp),y:x.trend?.healthScore||0})),'Health Score Trend','#22c55e',v=>Math.round(v)+'');
    renderSvgLineChart('mt-p95',machineData.map(x=>({x:mkLabel(x.timestamp),y:x.trend?.p95||0})),'P95 Latency Trend','#6366f1',v=>fmt(Math.round(v)));
  },0);
}

/* ── Run Diff (in Overview tab) ── */
function buildRunDiff(r) {
  const machineReports = allReports.filter(x=>x.machineId===r.machineId&&x.timestamp<r.timestamp).sort((a,b)=>b.timestamp-a.timestamp);
  if (!machineReports.length) return '<div style="color:#71717a;font-size:11px;margin-top:12px">No previous run from this machine to compare against.</div>';
  const prev = machineReports[0];
  const ct = r.trend||{}, pt = prev.trend||{};
  function diffRow(label,curr,old,lowerBetter,fmtFn) {
    if (curr==null||old==null) return '';
    const delta = curr-old;
    const pct = old!==0?((delta/old)*100).toFixed(1):'—';
    const isImproved = lowerBetter?delta<0:delta>0;
    const color = delta===0?'#71717a':isImproved?'#22c55e':'#ef4444';
    const arrow = delta===0?'→':isImproved?'▼':'▲';
    const sign = delta>0?'+':'';
    return '<div class="diff-grid-row"><div style="color:#a1a1aa">'+label+'</div><div class="mono" style="color:#71717a">'+fmtFn(old)+'</div><div class="mono" style="color:#d4d4d8;font-weight:600">'+fmtFn(curr)+'</div><div class="mono" style="color:'+color+';font-weight:600">'+arrow+' '+sign+fmtFn(delta)+' ('+pct+'%)</div></div>';
  }
  const fmtN = v=>String(Math.round(v));
  const fmtP = v=>(v||0).toFixed(1)+'%';
  return '<div class="d-section"><div class="d-section-title">📊 Diff vs Previous Run ('+fmtTime(prev.timestamp)+')</div><div class="diff-grid-row diff-grid-header"><div>Metric</div><div>Previous</div><div>Current</div><div>Change</div></div>'
    +diffRow('Health Score',ct.healthScore,pt.healthScore,false,fmtN)
    +diffRow('Total Requests',ct.totalRequests,pt.totalRequests,false,fmtN)
    +diffRow('Failed',ct.failed,pt.failed,true,fmtN)
    +diffRow('Avg Duration',ct.avgDuration,pt.avgDuration,true,v=>fmt(Math.round(v)))
    +diffRow('P95',ct.p95,pt.p95,true,v=>fmt(Math.round(v)))
    +diffRow('P99',ct.p99,pt.p99,true,v=>fmt(Math.round(v)))
    +diffRow('Slow Calls',ct.slowCalls,pt.slowCalls,true,fmtN)
    +diffRow('Success Rate',ct.successRate,pt.successRate,false,fmtP)
    +diffRow('JS Errors',ct.jsErrors,pt.jsErrors,true,fmtN)
    +diffRow('Net Failures',ct.networkFailures,pt.networkFailures,true,fmtN)
    +diffRow('Redundant',ct.redundantCalls,pt.redundantCalls,true,fmtN)
    +diffRow('Auth Vulns',ct.authVulnerabilities,pt.authVulnerabilities,true,fmtN)
    +diffRow('Throughput',ct.throughput,pt.throughput,false,v=>parseFloat(v||0).toFixed(1))
    +'</div>';
}

/* ── Tab: Waterfall (6th tab) ── */
function tabWaterfall(r) {
  const steps = r.stepTimings||[];
  if (!steps.length) return '<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Step Waterfall</div></div><div class="no-data">No step timing data. Run autoTask to generate step-by-step data.</div>';
  const maxDur = Math.max(...steps.map(s=>s.durationMs),1);
  const totalDur = steps.reduce((s,st)=>s+st.durationMs,0);
  const screenshots = r.stepScreenshots||[];
  const barsHtml = steps.map((s,i)=>{
    const barPct = Math.round((s.durationMs/maxDur)*100);
    const color = s.durationMs>10000?'#ef4444':s.durationMs>5000?'#eab308':'#22c55e';
    const failColor = s.apiFailedCount>0?'#ef4444':'#22c55e';
    const hasScreenshot = screenshots.find(ss=>ss.stepName===s.name);
    const ssBtn = hasScreenshot?'<span style="cursor:pointer;font-size:12px;color:#818cf8" data-ss-step="'+esc(s.name).replace(/"/g,"&quot;")+'" onclick="showStepScreenshot(this.dataset.ssStep)">📷</span>':'';
    return '<div class="wf-row"><div style="font-size:11px;color:#d4d4d8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+esc(s.name)+'"><span style="color:#71717a;font-size:9px;margin-right:6px;font-family:JetBrains Mono,monospace">'+(i+1)+'.</span>'+esc(s.name)+'</div><div class="wf-bar-bg"><div class="wf-bar-fill" style="width:'+barPct+'%;background:linear-gradient(90deg,'+color+','+color+'88)"></div></div><div class="mono" style="font-size:11px;color:'+color+';font-weight:700;text-align:right">'+fmt(s.durationMs)+'</div><div class="mono" style="font-size:10px;color:#71717a;text-align:center">'+s.apiCallCount+'</div><div class="mono" style="font-size:10px;color:'+failColor+';text-align:center;font-weight:'+(s.apiFailedCount>0?'700':'400')+'">'+s.apiFailedCount+'</div><div style="text-align:center">'+ssBtn+'</div></div>';
  }).join('');
  return '<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">⏱️ Step Duration Waterfall</div><button class="export-btn" onclick="exportTabData(&quot;waterfall&quot;)">📥 Export CSV</button></div>'
    +'<div style="background:rgba(99,102,241,0.06);border:1px solid rgba(99,102,241,0.2);border-radius:10px;padding:12px 16px;margin-bottom:16px;color:#a5b4fc;font-size:12px"><strong>'+steps.length+' steps</strong> — Total: '+fmt(totalDur)+' — Longest: '+fmt(maxDur)+(screenshots.length?' — 📷 '+screenshots.length+' screenshot(s)':'')+'</div>'
    +'<div class="wf-row wf-header"><div>Step</div><div>Duration Bar</div><div style="text-align:right">Duration</div><div style="text-align:center">APIs</div><div style="text-align:center">Fails</div><div style="text-align:center">📷</div></div>'
    +barsHtml;
}

/* ── Tab: Console (7th tab) ── */
function tabConsole(r) {
  const jsErrs = r.jsErrorsList||[];
  const consoleErrs = r.consoleErrorsFull||[];
  const consoleWarns = r.consoleWarningsFull||[];
  const totalIssues = jsErrs.length+consoleErrs.length+consoleWarns.length;
  if (totalIssues===0) return '<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Console & JS Errors</div></div><div class="alert-green">✅ No JS errors, console errors, or warnings detected.</div>';
  const cards = '<div class="d-metric-grid"><div class="d-metric"><div class="d-metric-val" style="color:'+(jsErrs.length>0?'#ef4444':'#22c55e')+'">'+jsErrs.length+'</div><div class="d-metric-lbl">JS Exceptions</div></div><div class="d-metric"><div class="d-metric-val" style="color:'+(consoleErrs.length>0?'#ef4444':'#22c55e')+'">'+consoleErrs.length+'</div><div class="d-metric-lbl">Console Errors</div></div><div class="d-metric"><div class="d-metric-val" style="color:'+(consoleWarns.length>0?'#eab308':'#22c55e')+'">'+consoleWarns.length+'</div><div class="d-metric-lbl">Warnings</div></div></div>';
  const jsHtml = jsErrs.length?'<div class="d-section"><div class="d-section-title">🔥 JS Exceptions ('+jsErrs.length+')</div>'+jsErrs.map(e=>'<div class="err-item"><div class="err-msg">'+esc(e.message)+'</div>'+(e.stepName?'<div class="err-step">During: '+esc(e.stepName)+'</div>':'')+'</div>').join('')+'</div>':'';
  const errHtml = consoleErrs.length?'<div class="d-section"><div class="d-section-title">❌ Console Errors ('+consoleErrs.length+')</div><div style="max-height:300px;overflow-y:auto">'+consoleErrs.map(e=>'<div class="net-item" style="border-left-color:rgba(239,68,68,0.5)"><div style="color:#fca5a5;font-family:JetBrains Mono,monospace;font-size:10px;word-break:break-all">'+esc(e)+'</div></div>').join('')+'</div></div>':'';
  const warnHtml = consoleWarns.length?'<div class="d-section"><div class="d-section-title">⚠️ Console Warnings ('+consoleWarns.length+')</div><div style="max-height:300px;overflow-y:auto">'+consoleWarns.map(w=>'<div class="err-item"><div style="color:#fde68a;font-family:JetBrains Mono,monospace;font-size:10px;word-break:break-all">'+esc(w)+'</div></div>').join('')+'</div></div>':'';
  // WebSocket messages section
  const wsMsgs = r.wsMessagesList||[];
  const wsHtml = wsMsgs.length?'<div class="d-section"><div class="d-section-title">🔌 WebSocket Messages ('+wsMsgs.length+')</div><table class="d-table"><thead><tr><th>Dir</th><th>URL</th><th>Payload</th><th>Time</th><th>Step</th></tr></thead><tbody>'+wsMsgs.map(m=>{
    const dirColor = m.direction==='sent'?'#818cf8':'#22c55e';
    const dirBg = m.direction==='sent'?'rgba(99,102,241,0.12)':'rgba(34,197,94,0.12)';
    const dirLabel = m.direction==='sent'?'↑ SENT':'↓ RECV';
    return '<tr><td><span style="font-size:10px;padding:2px 8px;border-radius:4px;font-weight:700;background:'+dirBg+';color:'+dirColor+'">'+dirLabel+'</span></td><td class="mono" style="font-size:9px;color:#71717a;max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(m.url)+'</td><td class="mono" style="font-size:9px;word-break:break-all;max-width:200px">'+esc(m.payload)+'</td><td class="mono" style="color:#71717a;font-size:10px">'+fmt(m.timestamp)+'</td><td style="color:#a1a1aa;font-size:10px">'+esc(m.stepName||'')+'</td></tr>';
  }).join('')+'</tbody></table></div>':'';
  return '<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Console & JS Errors</div></div>'+cards+jsHtml+errHtml+warnHtml+wsHtml;
}

/* ── Tab: Storage (8th tab) — localStorage + IndexedDB ── */
function tabStorage(r) {
  // localStorage section
  const ls = r.localStorageData;
  let lsHtml = '';
  if (ls) {
    const before = ls.before||{}, after = ls.after||{}, diffs = ls.diffs||[];
    const beforeCount = Object.keys(before).length, afterCount = Object.keys(after).length;
    const added = diffs.filter(d=>d.status==='added').length;
    const removed = diffs.filter(d=>d.status==='removed').length;
    const changed = diffs.filter(d=>d.status==='changed').length;
    const lsCards = '<div class="d-metric-grid"><div class="d-metric"><div class="d-metric-val">'+beforeCount+'</div><div class="d-metric-lbl">Keys at Start</div></div><div class="d-metric"><div class="d-metric-val">'+afterCount+'</div><div class="d-metric-lbl">Keys at End</div></div><div class="d-metric"><div class="d-metric-val" style="color:#22c55e">'+added+'</div><div class="d-metric-lbl">Added</div></div><div class="d-metric"><div class="d-metric-val" style="color:'+(removed>0?'#ef4444':'#22c55e')+'">'+removed+'</div><div class="d-metric-lbl">Removed</div></div><div class="d-metric"><div class="d-metric-val" style="color:#eab308">'+changed+'</div><div class="d-metric-lbl">Changed</div></div></div>';
    let diffsTable = '';
    if (diffs.length>0) {
      diffsTable = '<div class="d-section"><div class="d-section-title">Changes ('+diffs.length+')</div><table class="d-table"><thead><tr><th>Status</th><th>Key</th><th>Before</th><th>After</th></tr></thead><tbody>'+diffs.map(d=>{
        const col = d.status==='added'?'#22c55e':d.status==='removed'?'#ef4444':'#eab308';
        const icon = d.status==='added'?'➕':d.status==='removed'?'➖':'✏️';
        return '<tr><td style="color:'+col+';font-weight:700">'+icon+' '+d.status.toUpperCase()+'</td><td class="mono" style="font-size:10px;color:#a5b4fc">'+esc(d.key)+'</td><td class="mono" style="font-size:9px;color:#71717a;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+esc(d.before||'')+'">'+esc(d.before||'—')+'</td><td class="mono" style="font-size:9px;color:#d4d4d8;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+esc(d.after||'')+'">'+esc(d.after||'—')+'</td></tr>';
      }).join('')+'</tbody></table></div>';
    } else {
      diffsTable = '<div class="alert-green" style="margin-bottom:16px">✅ No localStorage changes detected during session.</div>';
    }
    lsHtml = '<div class="d-section"><div class="d-section-title">🗄️ LocalStorage</div>'+lsCards+diffsTable+'</div>';
  } else {
    lsHtml = '<div class="d-section"><div class="d-section-title">🗄️ LocalStorage</div><div style="color:#71717a;font-size:11px">No localStorage data. Run a newer test to populate.</div></div>';
  }
  // IndexedDB section
  const idb = r.indexedDB;
  let idbHtml = '';
  if (idb) {
    const stores = idb.objectStores||[];
    idbHtml = '<div class="d-section" style="margin-top:20px"><div class="d-section-title">🗃️ IndexedDB: '+esc(idb.databaseName)+' (v'+idb.version+')</div><div style="color:#a5b4fc;font-size:11px;margin-bottom:12px">'+stores.length+' object store(s)</div>'
      +'<table class="d-table"><thead><tr><th>Store Name</th><th>Key Path</th><th>Records</th><th>Sample Data</th></tr></thead><tbody>'
      +stores.map(s=>'<tr><td class="mono" style="color:#a5b4fc;font-weight:600">'+esc(s.name)+'</td><td class="mono" style="color:#71717a;font-size:10px">'+esc(s.keyPath||'auto')+'</td><td class="mono">'+s.recordCount+'</td><td style="max-width:200px"><div class="idb-sample">'+esc(JSON.stringify(s.sampleRecords?.[0]||{}).substring(0,200))+'</div></td></tr>').join('')
      +'</tbody></table></div>';
  } else {
    idbHtml = '<div class="d-section" style="margin-top:20px"><div class="d-section-title">🗃️ IndexedDB</div><div style="color:#71717a;font-size:11px">No IndexedDB data captured. Database "Posist-Data" not found or not accessible.</div></div>';
  }
  return '<div class="tab-header"><div class="d-section-title" style="margin-bottom:0;border:none;padding:0">Storage (LocalStorage + IndexedDB)</div></div>'+lsHtml+idbHtml;
}

/* ── Screenshot Modal (reuses compare overlay) ── */
function showStepScreenshot(stepName) {
  if (activeRowIdx<0) return;
  const r = allReports[activeRowIdx];
  const ss = (r.stepScreenshots||[]).find(s=>s.stepName===stepName);
  if (!ss) return;
  const modal = document.getElementById('compare-modal');
  modal.innerHTML = '<div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px"><div><div style="font-size:16px;font-weight:700;color:#fafafa">📷 Step Screenshot</div><div style="font-size:11px;color:#71717a;margin-top:4px">'+esc(stepName)+'</div></div><button class="drawer-close" onclick="closeCompare()" style="position:static;width:30px;height:30px;font-size:16px">×</button></div><div style="background:rgba(6,11,24,0.6);border:1px solid rgba(39,39,42,0.4);border-radius:12px;padding:8px;text-align:center"><img src="data:image/jpeg;base64,'+ss.jpeg+'" style="max-width:100%;border-radius:8px;display:block;margin:0 auto"/></div><div style="margin-top:10px;font-size:10px;color:#52525b;text-align:center">Captured during test execution — JPEG quality 40</div></div>';
  document.getElementById('compare-overlay').classList.add('open');
}

/* ── Export All Reports ── */
function exportAllReports() {
  if (!allReports.length) return;
  downloadCSV('all_reports_'+new Date().toISOString().slice(0,10)+'.csv',
    ['Time','Tester','MachineId','Platform','Health','Requests','Failed','AvgDuration','P95','P99','SlowCalls','JSErrors','NetFailures','AuthVulns','SuccessRate','Throughput','BillsPassed','BillsFailed'],
    allReports.map(r => {
      const t = r.trend||{};
      return [fmtTime(r.timestamp),r.testerName||'',r.machineId||'',r.platform||'',t.healthScore,t.totalRequests,t.failed,t.avgDuration,t.p95,t.p99,t.slowCalls,t.jsErrors,t.networkFailures,t.authVulnerabilities,t.successRate,t.throughput,t.billsPassed,t.billsFailed];
    })
  );
}

/* ── Keyboard shortcut ── */
document.addEventListener('keydown', e => { if (e.key==='Escape') { closeCompare(); closeDrawer(); } });

loadData();
startCountdown();
setInterval(() => { loadData(); startCountdown(); }, 30000);
</script>
</body>
</html>`;
}

// ── Request Handler ───────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST,GET', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }

  // POST /report — receive a report from a client machine
  if (req.method === 'POST' && url.pathname === '/report') {
    try {
      const body = await readBody(req);
      const data = JSON.parse(body);
      if (!data.machineId || !data.timestamp) {
        return sendJson(res, 400, { error: 'Missing machineId or timestamp' });
      }
      const filename = `${data.machineId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${data.timestamp}.json`;
      fs.writeFileSync(path.join(DATA_DIR, filename), JSON.stringify(data, null, 2));
      const displayName = data.testerName || data.machineId;
      console.log(`[${new Date().toLocaleTimeString()}] 📥 Report received from: ${displayName} (health: ${data.trend?.healthScore ?? '?'})`);
      return sendJson(res, 200, { ok: true, file: filename });
    } catch (err) {
      console.error('Error saving report:', err.message);
      return sendJson(res, 500, { error: err.message });
    }
  }

  // GET /api/reports — return all stored reports
  if (req.method === 'GET' && url.pathname === '/api/reports') {
    try {
      const reports = loadAllReports();
      return sendJson(res, 200, reports);
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // GET /api/clear — clear all stored reports (master use only)
  if (req.method === 'GET' && url.pathname === '/api/clear') {
    const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json'));
    files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
    console.log(`[${new Date().toLocaleTimeString()}] 🗑️  Cleared ${files.length} report(s)`);
    return sendJson(res, 200, { ok: true, cleared: files.length });
  }

  // GET / or /dashboard — serve the dashboard HTML
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/dashboard')) {
    return sendHtml(res, buildDashboard());
  }

  // 404
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════╗');
  console.log('  ║   📡  Central Report Server — RUNNING            ║');
  console.log('  ╠══════════════════════════════════════════════════╣');
  const ip = getLocalIP();
  console.log(`  ║   Dashboard  →  http://${ip}:${PORT}        ║`);
  console.log(`  ║   Local      →  http://localhost:${PORT}            ║`);
  console.log(`  ║   Reports stored in: server/data/                ║`);
  console.log('  ╚══════════════════════════════════════════════════╝');
  console.log('');
  console.log('  Waiting for reports from team machines...\n');
});
