/*
 * Histórico BMO (.brex / .brx) — leitura do relatório de disparo em XML.
 *
 * Módulo puro (sem DOM): lê os eventos do arquivo, converte o horário do
 * brex para o horário local usando o fuso informado e monta as marcações
 * de referência que são desenhadas nos gráficos. Essas marcações são apenas
 * balizas visuais: não entram em estatísticas, lista de intervalos nem PDF.
 * Quais eventos aparecem é decidido pela janela de tempo do registro carregado
 * (data e hora), e não pelo dia atual do computador.
 */
(function (root) {
  'use strict';

  const DEFAULT_BREX_OFFSET_HOURS = 3;
  const HOUR_MS = 3600 * 1000;
  const MIN_MARKER_SECONDS = 1;
  const DAY_MS = 24 * HOUR_MS;

  function requireTag(block, tag, context) {
    const match = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
    if (!match) {
      throw new Error(`Arquivo BMO inválido: campo ${tag} ausente em ${context}.`);
    }
    return match[1].trim();
  }

  function optionalTag(block, tag) {
    const match = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
    return match ? match[1].trim() : null;
  }

  function parseWallClock(dateText, timeText, label) {
    const dateMatch = String(dateText).match(/^(\d{4})[\/-](\d{2})[\/-](\d{2})$/);
    const timeMatch = String(timeText).match(/^(\d{2}):(\d{2}):(\d{2})$/);
    if (!dateMatch || !timeMatch) {
      throw new Error(`Arquivo BMO inválido: ${label} com formato inesperado (${dateText} ${timeText}).`);
    }
    const [, yyyy, mm, dd] = dateMatch;
    const [, hh, mi, ss] = timeMatch;
    const ms = new Date(
      Number(yyyy), Number(mm) - 1, Number(dd),
      Number(hh), Number(mi), Number(ss)
    ).getTime();
    if (!Number.isFinite(ms)) {
      throw new Error(`Arquivo BMO inválido: ${label} não é uma data válida.`);
    }
    return ms;
  }

  /**
   * Lê o XML do brex e devolve os eventos com horário "de parede" do brex.
   * Falhas de estrutura geram erro explícito (sem fallback silencioso).
   */
  function parseBmoXml(text, fileName = 'historico.brex') {
    const source = String(text ?? '').replace(/^﻿/, '');
    if (!source.trim()) {
      throw new Error('O arquivo BMO está vazio.');
    }
    if (!/<DB_BLASTREPORT_EXCHANGE[\s>]/.test(source)) {
      throw new Error('Arquivo BMO inválido: raiz DB_BLASTREPORT_EXCHANGE não encontrada.');
    }

    const contextMatch = source.match(/<BLAST_CONTEXT\b[\s\S]*?<\/BLAST_CONTEXT>/);
    if (!contextMatch) {
      throw new Error('Arquivo BMO inválido: bloco BLAST_CONTEXT ausente.');
    }
    const blastEventId = requireTag(contextMatch[0], 'BLAST_EVENT_ID', 'BLAST_CONTEXT');

    const dataBlocks = source.match(/<DATA\b[\s\S]*?<\/DATA>/g) || [];
    if (!dataBlocks.length) {
      throw new Error('Arquivo BMO sem eventos: bloco DATA ausente.');
    }

    const events = dataBlocks.map((block, index) => {
      const context = `DATA #${index + 1}`;
      const bpexId = optionalTag(block, 'BPEX_ID');
      const name = optionalTag(block, 'DISPLAYED_NAME') || `Evento ${index + 1}`;
      const firingDate = requireTag(block, 'FIRING_DATE', context);
      const firingStart = requireTag(block, 'FIRING_TIME_START', context);
      const firingEnd = optionalTag(block, 'FIRING_TIME_END') || firingStart;

      const wallStart = parseWallClock(firingDate, firingStart, `${context} FIRING_TIME_START`);
      let wallEnd = parseWallClock(firingDate, firingEnd, `${context} FIRING_TIME_END`);
      // Disparo que cruza a meia-noite: o fim cai no dia seguinte.
      if (wallEnd < wallStart) wallEnd += DAY_MS;

      return {
        id: blastEventId,
        bpexId,
        name,
        firingDate,
        firingStart,
        firingEnd,
        wallStart,
        wallEnd
      };
    });

    return { fileName, blastEventId, events };
  }

  /** Converte o horário do brex para o horário local: local = brex − offset. */
  function toLocalEvents(events, offsetHours = DEFAULT_BREX_OFFSET_HOURS) {
    const offsetMs = Number(offsetHours) * HOUR_MS;
    if (!Number.isFinite(offsetMs)) {
      throw new Error('Fuso do brex inválido.');
    }
    return events.map(event => ({
      ...event,
      localStart: event.wallStart - offsetMs,
      localEnd: event.wallEnd - offsetMs
    }));
  }

  /** Identifica um disparo para não repetir o mesmo evento ao somar arquivos. */
  function eventKey(event) {
    return [event.bpexId || '', event.id, event.firingDate, event.firingStart, event.firingEnd].join('|');
  }

  /**
   * Soma eventos de um ou mais brex, mantendo a ordem de chegada e
   * descartando repetições do mesmo disparo (mesmo BPEX_ID e horário).
   */
  function mergeEvents(...eventLists) {
    const seen = new Set();
    const merged = [];
    eventLists.flat().forEach(event => {
      const key = eventKey(event);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(event);
    });
    return merged;
  }

  /**
   * Monta as marcações de referência em segundos a partir do início do registro.
   * A janela do próprio registro (data e hora) decide quais eventos são desenhados.
   * Eventos fora dessa janela são contados em `outside`, não desenhados.
   */
  function buildBmoMarkers(localEvents, recordStartMs, durationSec) {
    const markers = [];
    let outside = 0;
    if (!Number.isFinite(recordStartMs) || !Number.isFinite(durationSec)) {
      return { markers, outside: localEvents.length };
    }

    localEvents.forEach(event => {
      const start = (event.localStart - recordStartMs) / 1000;
      let end = (event.localEnd - recordStartMs) / 1000;
      if (end < 0 || start > durationSec) {
        outside += 1;
        return;
      }
      if (end - start < MIN_MARKER_SECONDS) end = start + MIN_MARKER_SECONDS;
      markers.push({
        id: event.id,
        name: event.name,
        label: `BMO ${event.id}`,
        start,
        end
      });
    });

    return { markers, outside };
  }

  const api = {
    DEFAULT_BREX_OFFSET_HOURS,
    parseBmoXml,
    toLocalEvents,
    mergeEvents,
    buildBmoMarkers
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.BMO = api;
})(typeof window !== 'undefined' ? window : globalThis);
