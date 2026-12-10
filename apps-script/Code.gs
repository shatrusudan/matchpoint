/**
 * MatchPoint Google Workspace connector (Gmail + Drive + Sheets), runs as Google Apps Script in YOUR account.
 * No OAuth app to verify: the script uses your own Gmail/Drive permissions and pushes files to MatchPoint.
 *
 * Setup (5 min): script.google.com > New project > paste this file (+ appsscript.json),
 * Project Settings > Script properties:
 *   MATCHPOINT_URL   e.g. https://asia-south1-<project>.cloudfunctions.net   (no trailing slash)
 *   MATCHPOINT_KEY   the MATCHPOINT_API_KEY secret
 *   DRIVE_FOLDER_ID  (optional) id of your "Invoices" Drive folder
 *   SHEET_ID         (optional) a Google Sheet to export the reconciliation into
 * Then run setup() once and accept the permissions. It installs time triggers.
 */

const GMAIL_QUERY = 'has:attachment (filename:pdf OR filename:jpg OR filename:png) ' +
  '(invoice OR receipt OR rechnung OR factura OR bill) newer_than:30d -label:matchpoint/processed';

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncGmail').timeBased().everyMinutes(5).create();
  if (prop_('DRIVE_FOLDER_ID')) ScriptApp.newTrigger('syncDrive').timeBased().everyMinutes(5).create();
  if (prop_('SHEET_ID')) ScriptApp.newTrigger('exportToSheet').timeBased().everyHours(1).create();
  syncGmail();
  if (prop_('DRIVE_FOLDER_ID')) syncDrive();
  if (prop_('SHEET_ID')) exportToSheet();
}

/** Gmail: invoice/receipt attachments -> MatchPoint, then label the thread so it isn't sent twice. */
function syncGmail() {
  const done = GmailApp.getUserLabelByName('matchpoint/processed') || GmailApp.createLabel('matchpoint/processed');
  const threads = GmailApp.search(GMAIL_QUERY, 0, 20);
  threads.forEach((thread) => {
    let ok = true;
    thread.getMessages().forEach((msg) => {
      msg.getAttachments({ includeInlineImages: false }).forEach((att) => {
        const type = att.getContentType();
        if (!/pdf|image/.test(type) || att.getSize() > 10 * 1024 * 1024) return;
        ok = send_(att.getBytes(), type, att.getName(), 'gmail', { from: msg.getFrom(), subject: msg.getSubject(), messageId: msg.getId() }) && ok;
      });
    });
    if (ok) thread.addLabel(done);
  });
}

/** Drive: new files in the Invoices folder -> MatchPoint, then move them to Invoices/Processed. */
function syncDrive() {
  const folder = DriveApp.getFolderById(prop_('DRIVE_FOLDER_ID'));
  const it = folder.getFoldersByName('Processed');
  const processed = it.hasNext() ? it.next() : folder.createFolder('Processed');
  const files = folder.getFiles();
  let n = 0;
  while (files.hasNext() && n < 20) {
    const f = files.next();
    const type = f.getMimeType();
    if (!/pdf|image/.test(type) || f.getSize() > 10 * 1024 * 1024) continue;
    if (send_(f.getBlob().getBytes(), type, f.getName(), 'drive', { driveFileId: f.getId(), url: f.getUrl() })) {
      f.moveTo(processed);
      n++;
    }
  }
}

/** Sheets: KPI header + one row per match/exception, refreshed hourly (or run it manually). */
function exportToSheet() {
  const res = UrlFetchApp.fetch(`${prop_('MATCHPOINT_URL')}/report`, { headers: { 'x-matchpoint-key': prop_('MATCHPOINT_KEY') }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error(`report ${res.getResponseCode()}: ${res.getContentText()}`);
  const { kpis, baseCcy, rows, fees, generatedAt } = JSON.parse(res.getContentText());
  const ss = SpreadsheetApp.openById(prop_('SHEET_ID'));
  const sh = ss.getSheetByName('Reconciliation') || ss.insertSheet('Reconciliation');
  sh.clear();
  sh.getRange(1, 1, 2, 5).setValues([
    ['Volume (' + baseCcy + ')', 'Auto-matched %', 'Hidden FX fees (' + baseCcy + ')', 'Open exceptions', 'Updated'],
    [kpis.volume, kpis.autoMatchedPct, kpis.fxFees, kpis.exceptions, generatedAt],
  ]).setFontWeight('bold');
  if (rows.length) {
    const headers = Object.keys(rows[0]);
    sh.getRange(4, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#e8eaf6');
    sh.getRange(5, 1, rows.length, headers.length).setValues(rows.map((r) => headers.map((h) => r[h])));
    sh.setFrozenRows(4);
    sh.autoResizeColumns(1, headers.length);
  }
  const fx = ss.getSheetByName('FX fees') || ss.insertSheet('FX fees');
  fx.clear();
  fx.getRange(1, 1, 1, 5).setValues([['Vendor', 'Invoice', 'Settled', 'Fee %', 'Fee']]).setFontWeight('bold');
  if (fees.length) fx.getRange(2, 1, fees.length, 5).setValues(fees.map((f) => [f.vendor, f.invoice, f.settled, f.feePct, f.fee]));
}

function send_(bytes, mimeType, fileName, source, meta) {
  const res = UrlFetchApp.fetch(`${prop_('MATCHPOINT_URL')}/ingest`, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-matchpoint-key': prop_('MATCHPOINT_KEY') },
    payload: JSON.stringify({ fileName, mimeType, data: Utilities.base64Encode(bytes), source, meta }),
    muteHttpExceptions: true,
  });
  const ok = res.getResponseCode() === 200;
  console.log(`${source} ${fileName}: ${res.getResponseCode()} ${res.getContentText().slice(0, 200)}`);
  return ok;
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
