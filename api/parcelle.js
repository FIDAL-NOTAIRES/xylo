/* ============================================================
   XYLO — /api/parcelle
   ------------------------------------------------------------
   01/01/2027 (JFD, piste 3). Interface machine, destinée à MARTEAU.
   Rend, PARCELLE PAR PARCELLE, ce que la page lit par la géométrie :
   débroussaillement (couche nationale de l'IGN) et bruit des
   aéroports (plans d'exposition au bruit de la DGAC), avec les TROIS
   ÉTATS arrêtés le 29/08/2026 : en totalité, en partie (part de la
   surface, sans seuil), hors périmètre.

   Entrée  : POST /api/parcelle  { "parcelles": ["13095000AW0395", …] }
             (identifiant de parcelle à 14 caractères ; 8 au plus par appel)
   Sortie  : { interroge_le, parcelles: { "<code>": {
               statut: ok | introuvable | erreur,
               debroussaillement: null (source muette) | { concerne, etat, part, zonage_approuve_le },
               bruit: null (source muette) | [ { aerodrome, plan_du, zone, etat, part } ] } } }
             etat : totalite | partie | limite ; part : pour cent, mesurée par sondage (indicative).

   Mêmes calculs que la page (index.html) : un semis de 90 × 90 points
   sur la parcelle, chacun testé contre le périmètre. La porte
   /api/situation (termites, mérule, par commune) n'est pas touchée.
   ============================================================ */
"use strict";

const WFS = "https://data.geopf.fr/wfs/ows";
const WMS = "https://data.geopf.fr/wms-v/ows";
const MAX = 8, SIMULTANEES = 2, DELAI = 25000;

async function lire(url) {
  const ctl = new AbortController();
  const m = setTimeout(() => ctl.abort(), DELAI);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "XYLO (FIDAL Notaires)" } });
    if (!r.ok) throw new Error("source " + r.status);
    return await r.json();
  } finally { clearTimeout(m); }
}
const polysDe = (g) => (!g ? [] : (g.type === "Polygon" ? [g.coordinates] : g.coordinates));
const anneaux = (g) => polysDe(g).map((p) => p[0]).filter(Boolean);
function boite(rings) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) for (const p of r) {
    if (p[0] < b[0]) b[0] = p[0]; if (p[1] < b[1]) b[1] = p[1]; if (p[0] > b[2]) b[2] = p[0]; if (p[1] > b[3]) b[3] = p[1];
  }
  return b;
}
const croisent = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
function dansAnneau(pt, ring) {
  const x = pt[0], y = pt[1]; let dedans = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) dedans = !dedans;
  }
  return dedans;
}
function dansPolys(pt, polys) {
  for (const p of polys) {
    if (!p[0] || !dansAnneau(pt, p[0])) continue;
    let trou = false;
    for (let k = 1; k < p.length; k++) if (dansAnneau(pt, p[k])) { trou = true; break; }
    if (!trou) return true;
  }
  return false;
}
const sommets = (g) => polysDe(g).flat(2);
const seTouchent = (a, b) => sommets(a).some((pt) => dansPolys(pt, polysDe(b))) || sommets(b).some((pt) => dansPolys(pt, polysDe(a)));
function wkt(g) {
  return "MULTIPOLYGON(" + polysDe(g).map((p) => "(" + p.map((ring) => "(" + ring.map((pt) => pt[0] + " " + pt[1]).join(",") + ")").join(",") + ")").join(",") + ")";
}
/* Part de la parcelle dans le périmètre : { etat, part } ; null si la mesure est impossible. */
function recouvrement(geom, polys) {
  if (!geom || !polys || !polys.length) return null;
  const bp = boite(anneaux(geom)), pp = polysDe(geom), N = 90;
  const proches = polys.filter((p) => p[0] && croisent(boite([p[0]]), bp));
  let total = 0, dedans = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const pt = [bp[0] + (i + 0.5) * (bp[2] - bp[0]) / N, bp[1] + (j + 0.5) * (bp[3] - bp[1]) / N];
    if (!dansPolys(pt, pp)) continue;
    total++; if (dansPolys(pt, proches)) dedans++;
  }
  if (!total) return null;
  if (dedans === total) return { etat: "totalite", part: 100 };
  if (!dedans) return { etat: "limite", part: 0 };
  return { etat: "partie", part: Math.min(99, Math.max(1, Math.round(100 * dedans / total))) };
}
async function cadastre(code) {
  const m = String(code).match(/^([0-9AB][0-9AB]\d{3})(\d{3})([0-9A-Z]{2})(\d{4})$/);
  if (!m) return { statut: "erreur", raison: "identifiant de parcelle illisible" };
  let insee = m[1], arr = "";
  if (/^751(0[1-9]|1\d|20)$/.test(insee)) { arr = insee.slice(2); insee = "75056"; }
  else if (/^6938[1-9]$/.test(insee)) { arr = insee.slice(2); insee = "69123"; }
  else if (/^132(0[1-9]|1[0-6])$/.test(insee)) { arr = insee.slice(2); insee = "13055"; }
  const u = "https://apicarto.ign.fr/api/cadastre/parcelle?code_insee=" + insee + (arr ? "&code_arr=" + arr : "") +
    "&section=" + m[3] + "&numero=" + m[4] + (m[2] !== "000" ? "&com_abs=" + m[2] : "");
  let j; try { j = await lire(u); } catch (e) { return { statut: "erreur", raison: "cadastre injoignable" }; }
  const f = (j.features || []);
  if (f.length !== 1) return { statut: f.length ? "erreur" : "introuvable", raison: f.length ? "plusieurs parcelles répondent à cet identifiant" : undefined };
  return { statut: "ok", geom: f[0].geometry };
}
async function debroussaillement(geom) {
  const base = WFS + "?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=" + encodeURIComponent("DEBROUSSAILLEMENT:debroussaillement") +
    "&OUTPUTFORMAT=application/json&COUNT=5";
  const filtre = "&CQL_FILTER=" + encodeURIComponent("INTERSECTS(geom,SRID=4326;" + wkt(geom) + ")");
  const j = await lire(base + "&PROPERTYNAME=dept,source,dat_ap_old" + filtre);
  const touche = (j.features || []).map((f) => f.properties || {});
  if (!touche.length) return { concerne: false };
  const date = touche[0].dat_ap_old || null;
  try {
    /* le tracé : des massifs entiers, demandés en longitude / latitude ; on ne garde que les polygones proches */
    const t = await lire(base + "&SRSNAME=EPSG:4326" + filtre);
    const bp = boite(anneaux(geom)), zone = [bp[0] - 0.012, bp[1] - 0.012, bp[2] + 0.012, bp[3] + 0.012], polys = [];
    for (const f of (t.features || [])) for (const p of polysDe(f.geometry)) if (p[0] && croisent(boite([p[0]]), zone)) polys.push(p);
    const r = recouvrement(geom, polys);
    return { concerne: true, etat: r ? r.etat : null, part: r ? r.part : null, zonage_approuve_le: date };
  } catch (e) { return { concerne: true, etat: null, part: null, zonage_approuve_le: date }; }
}
async function bruit(geom) {
  const a = anneaux(geom); let sx = 0, sy = 0, n = 0;
  for (const r of a) for (const p of r) { sx += p[0]; sy += p[1]; n++; }
  const c = [sx / n, sy / n], d = 0.008;
  const j = await lire(WMS + "?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=dgac_peb_plan_wmsv&QUERY_LAYERS=dgac_peb_plan_wmsv&CRS=CRS:84&BBOX=" +
    [c[0] - d, c[1] - d, c[0] + d, c[1] + d].join(",") + "&WIDTH=101&HEIGHT=101&I=50&J=50&BUFFER=60&STYLES=&FORMAT=image/png&FEATURE_COUNT=40&INFO_FORMAT=application/json");
  const vus = new Set(), zones = [];
  for (const f of (j.features || [])) {
    if (!f.geometry || !seTouchent(geom, f.geometry)) continue;
    const p = f.properties || {}, cle = (p.code_oaci || "") + "|" + (p.zone || "");
    if (vus.has(cle)) continue; vus.add(cle);
    const r = recouvrement(geom, polysDe(f.geometry));
    zones.push({ aerodrome: p.nom || p.code_oaci || null, plan_du: String(p.date_arret || "").slice(0, 10) || null, zone: p.zone || null,
      etat: r ? r.etat : null, part: r ? r.part : null });
  }
  zones.sort((x, y) => String(x.zone).localeCompare(String(y.zone)));
  return zones;
}
async function traiter(code) {
  const c = await cadastre(code);
  if (c.statut !== "ok") return { statut: c.statut, raison: c.raison };
  const out = { statut: "ok", debroussaillement: null, bruit: null };
  try { out.debroussaillement = await debroussaillement(c.geom); } catch (e) { out.debroussaillement = null; }
  try { out.bruit = await bruit(c.geom); } catch (e) { out.bruit = null; }
  return out;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ erreur: "POST attendu" });
  let corps = req.body;
  if (typeof corps === "string") { try { corps = JSON.parse(corps); } catch (e) { corps = {}; } }
  const demandees = [...new Set(((corps && corps.parcelles) || []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
  if (!demandees.length) return res.status(400).json({ erreur: "parcelles requises" });
  const lot = demandees.slice(0, MAX), sortie = {};
  let i = 0;
  const ouvrier = async () => {
    while (i < lot.length) {
      const code = lot[i++];
      try { sortie[code] = await traiter(code); } catch (e) { sortie[code] = { statut: "erreur", raison: String(e && e.message || e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SIMULTANEES, lot.length) }, ouvrier));
  return res.status(200).json({
    interroge_le: new Date().toISOString(),
    source: "IGN (couche Débroussaillement) et DGAC (plans d'exposition au bruit), par la Géoplateforme",
    mesure: "part de surface mesurée par sondage, indicative",
    non_traitees: demandees.length - lot.length,
    parcelles: sortie,
  });
};
