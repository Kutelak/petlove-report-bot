const { normalizarPlaca } = require('../lib/utils');
const { extrairCoordenadas, coordsDaUrl, limparLinkMaps } = require('../lib/coordinates');

function extrairUrlMaps(texto) {
  const urls =
    String(texto || '').match(/https?:\/\/[^\s<>]+/gi) || [];

  for (let u of urls) {
    // Remove pontuação que o WhatsApp/operador pode deixar colada ao link.
    u = u.replace(/[),.;]+$/, '');

    // A BRK às vezes envia o short-link do Maps com um hífen extra no fim
    // (ex.: https://maps.app.goo.gl/ABC123-). Esse caractere não pertence ao
    // Dynamic Link e faz o Google retornar "Dynamic Link Not Found".
    if (/^https?:\/\/maps\.app\.goo\.gl\//i.test(u)) {
      u = u.replace(/-+$/, '');
    }

    if (
      /maps\.app\.goo\.gl|google\.[^/]+\/maps|goo\.gl\/maps|maps\.google/i.test(
        u
      )
    ) {
      try { return limparLinkMaps(u); } catch (_) { /* Ignora domínio parecido com Maps. */ }
    }
  }

  return null;
}

/*
 * Reconhece uma placa brasileira mesmo que ela NÃO
 * esteja entre as placas solicitadas neste ciclo.
 *
 * Exemplos:
 * ZXJ9B29
 * ZXB3D17
 * ZXA2H19
 * ZXH6B45
 * ABC1234
 */
function extrairPlacasGenericas(texto) {
  const encontrados = [];

  const regex =
    /\b[A-Z]{3}[ \t-]*\d[A-Z0-9]\d{2}\b/gi;

  for (
    const match
    of String(texto || '')
      .toUpperCase()
      .matchAll(regex)
  ) {
    const placa =
      normalizarPlaca(match[0]);

    if (
      placa &&
      !encontrados.includes(placa)
    ) {
      encontrados.push(placa);
    }
  }

  return encontrados;
}

class BrkParser {
  constructor(placas) {
    /*
     * Placas que realmente queremos obter neste ciclo.
     */
    this.placas = [
      ...new Set(
        (placas || [])
          .map(normalizarPlaca)
          .filter(Boolean)
      )
    ];

    this.placasDesejadas =
      new Set(this.placas);

    /*
     * Guarda a última placa citada por cada autor.
     *
     * IMPORTANTE:
     * pode guardar inclusive uma placa que NÃO esteja
     * sendo monitorada no ciclo.
     */
    this.contextoPorAutor =
      new Map();

  }

  placasNoTexto(texto) {
    return extrairPlacasGenericas(texto).filter(placa => this.placasDesejadas.has(placa));
  }

  consumir(mensagem) {
    const texto =
      String(
        mensagem &&
        mensagem.texto ||
        ''
      ).trim();

    const autor =
      String(
        mensagem &&
        mensagem.autor ||
        'BRK'
      ).trim() || 'BRK';

    if (!texto) {
      return [];
    }

    const resultados = [];

    const linhas =
      texto
        .split(/\r?\n/)
        .map(x => x.trim())
        .filter(Boolean);

    let placaAtual =
      this.contextoPorAutor.get(
        autor
      ) || null;

    for (const linha of linhas) {
      /*
       * Primeiro procuramos QUALQUER placa brasileira,
       * não apenas as que estão sendo monitoradas.
       *
       * Isso impede:
       *
       * ZXB3D17
       * link GCV
       * ZXA2H19
       * link CTA
       *
       * de fazer o link da CTA ser atribuído à GCV.
       */
      const placasGenericas =
        extrairPlacasGenericas(
          linha
        );

      if (placasGenericas.length) {
        placaAtual =
          placasGenericas[
            placasGenericas.length - 1
          ];
      } else if (/\b[A-Z]{3}[\s-]*\d[A-Z0-9 -]{2,5}\b/i.test(linha)) {
        // Uma placa aparente, mas incompleta/ilegível, não pode herdar a
        // placa anterior do autor e atribuir a localização ao caminhão errado.
        placaAtual = null;
      }

      const url =
        extrairUrlMaps(linha);

      const coords =
        url ? coordsDaUrl(url) : extrairCoordenadas(linha.replace(/https?:\/\/\S+/gi, ''));

      /*
       * Só devolvemos resultado se a placa atual
       * estiver entre as placas desejadas neste ciclo.
       *
       * Mesmo assim, o contexto continua acompanhando
       * outras placas para não misturar respostas.
       */
      if (
        (url || coords) &&
        placaAtual &&
        this.placasDesejadas.has(
          placaAtual
        )
      ) {
        resultados.push({
          placa: placaAtual,
          url,
          coords,
          autor,
          textoOriginal: texto
        });
      }
    }

    /*
     * Formato onde placa + coordenada/link aparecem
     * dentro de uma única mensagem estruturada.
     */
    if (!resultados.length && !/\b[A-Z]{3}[\s-]*\d[A-Z0-9 -]{2,5}\b/i.test(texto.replace(/\b[A-Z]{3}[ \t-]*\d[A-Z0-9]\d{2}\b/gi, ''))) {
      const placasGenericas =
        extrairPlacasGenericas(
          texto
        );

      if (placasGenericas.length) {
        placaAtual =
          placasGenericas[
            placasGenericas.length - 1
          ];
      }

      const url =
        extrairUrlMaps(texto);

      const coords =
        url ? coordsDaUrl(url) : extrairCoordenadas(texto.replace(/https?:\/\/\S+/gi, ''));

      if (
        (url || coords) &&
        placaAtual &&
        this.placasDesejadas.has(
          placaAtual
        )
      ) {
        resultados.push({
          placa: placaAtual,
          url,
          coords,
          autor,
          textoOriginal: texto
        });
      }
    }

    /*
     * Mesmo uma placa que não nos interessa precisa
     * permanecer no contexto.
     */
    if (placaAtual) {
      this.contextoPorAutor.set(
        autor,
        placaAtual
      );
    } else {
      this.contextoPorAutor.delete(autor);
    }

    /*
     * Mantém somente a última localização encontrada
     * para cada placa nesta mensagem.
     */
    const unicos =
      new Map();

    for (const r of resultados) {
      unicos.set(
        r.placa,
        r
      );
    }

    return [
      ...unicos.values()
    ];
  }
}

module.exports = {
  BrkParser,
  extrairUrlMaps,
  extrairCoordenadas,
  extrairPlacasGenericas
};
