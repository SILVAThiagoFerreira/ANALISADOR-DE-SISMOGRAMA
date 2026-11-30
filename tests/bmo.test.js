// Testes do módulo de histórico BMO (.brex). Rodar com: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const BMO = require(path.join(__dirname, '..', 'assets', 'bmo.js'));

function brexXml({ blastId = '3221795792832', events = [{ name: 'PRECORTE', bpex: '117688216140540', date: '2026/11/27', start: '15:22:01', end: '15:22:05' }] } = {}) {
  const dataBlocks = events.map((ev, i) => `
\t<DATA DBD_SN="352">
\t\t<BPEX_ID>${ev.bpex || String(1000 + i)}</BPEX_ID>
\t\t<DISPLAYED_NAME>${ev.name}</DISPLAYED_NAME>
\t\t<SUMMARY_UNIT>
\t\t\t<CHRONO>
\t\t\t\t<TESTING_DATE>${ev.date}</TESTING_DATE>
\t\t\t\t<TESTING_TIME>15:20:35</TESTING_TIME>
\t\t\t\t<FIRING_DATE>${ev.date}</FIRING_DATE>
\t\t\t\t<FIRING_TIME_START>${ev.start}</FIRING_TIME_START>
\t\t\t\t<FIRING_TIME_END>${ev.end}</FIRING_TIME_END>
\t\t\t</CHRONO>
\t\t</SUMMARY_UNIT>
\t</DATA>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<DB_BLASTREPORT_EXCHANGE>
\t<XSD_VERSION>1.2</XSD_VERSION>
\t<BLAST_CONTEXT BLAST_MODE="MONO">
\t\t<BLAST_EVENT_ID>${blastId}</BLAST_EVENT_ID>
\t\t<RBC_ID>322</RBC_ID>
\t</BLAST_CONTEXT>${dataBlocks}
</DB_BLASTREPORT_EXCHANGE>
`;
}

test('lê o evento, o id do blast e os horários de disparo do brex', () => {
  const parsed = BMO.parseBmoXml(brexXml(), 'BMO352.brex');
  assert.equal(parsed.fileName, 'BMO352.brex');
  assert.equal(parsed.blastEventId, '3221795792832');
  assert.equal(parsed.events.length, 1);
  const [ev] = parsed.events;
  assert.equal(ev.id, '3221795792832');
  assert.equal(ev.name, 'PRECORTE');
  assert.equal(ev.firingDate, '2026/11/27');
  assert.equal(ev.firingStart, '15:22:01');
  assert.equal(ev.firingEnd, '15:22:05');
});

test('aceita BOM e rejeita arquivo que não é brex', () => {
  assert.doesNotThrow(() => BMO.parseBmoXml('﻿' + brexXml()));
  assert.throws(() => BMO.parseBmoXml('<html></html>'), /DB_BLASTREPORT_EXCHANGE/);
  assert.throws(() => BMO.parseBmoXml(''), /vazio/);
});

test('rejeita evento sem horário de disparo em vez de ignorar silenciosamente', () => {
  const broken = brexXml().replace('<FIRING_TIME_START>15:22:01</FIRING_TIME_START>', '');
  assert.throws(() => BMO.parseBmoXml(broken), /FIRING_TIME_START/);
});

test('fuso padrão +3: 15:22 do brex vira 12:22 local', () => {
  const parsed = BMO.parseBmoXml(brexXml());
  const [local] = BMO.toLocalEvents(parsed.events);
  const d = new Date(local.localStart);
  assert.equal(d.getHours(), 12);
  assert.equal(d.getMinutes(), 22);
  assert.equal(d.getSeconds(), 1);
  assert.equal(BMO.DEFAULT_BREX_OFFSET_HOURS, 3);
});

test('fuso selecionado muda a conversão (0 = sem ajuste)', () => {
  const parsed = BMO.parseBmoXml(brexXml());
  const [local] = BMO.toLocalEvents(parsed.events, 0);
  assert.equal(new Date(local.localStart).getHours(), 15);
});

test('a janela do registro decide, não o dia atual do computador', () => {
  // Registro de 19/11 11:56:02 com 1731 s; brex 15:22 (+3 h) = 12:22 local, dentro da janela.
  // O resultado não pode depender de "hoje": o mesmo evento aparece com qualquer data de sistema.
  const xml = brexXml({
    events: [
      { name: 'REGISTRO', date: '2026/11/19', start: '15:22:01', end: '15:22:05' },
      { name: 'OUTRO_DIA', date: '2026/11/13', start: '15:01:09', end: '15:01:20' }
    ]
  });
  const local = BMO.toLocalEvents(BMO.parseBmoXml(xml).events, 3);
  const recordStart = new Date(2026, 10, 19, 11, 56, 2).getTime();
  const { markers, outside } = BMO.buildBmoMarkers(local, recordStart, 1731);
  assert.deepEqual(markers.map(m => m.name), ['REGISTRO']);
  assert.equal(outside, 1);
});

test('mergeEvents soma brex diferentes e não repete o mesmo disparo', () => {
  const a = BMO.parseBmoXml(brexXml({ events: [{ name: 'A', bpex: '1', date: '2026/11/19', start: '15:00:00', end: '15:00:04' }] })).events;
  const b = BMO.parseBmoXml(brexXml({ events: [{ name: 'B', bpex: '2', date: '2026/11/13', start: '15:01:09', end: '15:01:20' }] })).events;
  const merged = BMO.mergeEvents(a, b, a);
  assert.deepEqual(merged.map(e => e.name), ['A', 'B']);
});

test('marcação fica na posição do registro e recebe o id do evento', () => {
  // registro CORRIDOR começa às 11:56:02 local e tem 1731 s (EventTime e RecordTime do CSV real)
  const recordStart = new Date(2026, 10, 27, 11, 56, 2).getTime();
  const local = BMO.toLocalEvents(BMO.parseBmoXml(brexXml()).events, 3);
  const { markers, outside } = BMO.buildBmoMarkers(local, recordStart, 1731);
  assert.equal(outside, 0);
  assert.equal(markers.length, 1);
  assert.equal(markers[0].label, 'BMO 3221795792832');
  assert.ok(Math.abs(markers[0].start - 1559) < 0.01, `start ${markers[0].start}`);
  assert.ok(Math.abs(markers[0].end - 1563) < 0.01, `end ${markers[0].end}`);
});

test('evento fora da janela do registro é contado, não desenhado', () => {
  const recordStart = new Date(2026, 10, 27, 11, 56, 2).getTime();
  const local = BMO.toLocalEvents(BMO.parseBmoXml(brexXml()).events, 0);
  const { markers, outside } = BMO.buildBmoMarkers(local, recordStart, 60);
  assert.equal(markers.length, 0);
  assert.equal(outside, 1);
});

test('disparo que cruza a meia-noite termina no dia seguinte', () => {
  const xml = brexXml({ events: [{ name: 'VIRADA', date: '2026/11/27', start: '23:59:59', end: '00:00:02' }] });
  const parsed = BMO.parseBmoXml(xml);
  const ev = parsed.events[0];
  assert.equal(ev.wallEnd - ev.wallStart, 3000);
});
