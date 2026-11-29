/* Cálculo de manzanas y lotes en segundo plano (no congela la pantalla). */
importScripts('vendor/clipper.min.js', 'core.js');
self.onmessage = function (e) {
  var m = e.data, t0 = Date.now();
  try { var r = self.MZCore.computeTileJob(m); r.id = m.id; r.ms = Date.now() - t0; self.postMessage(r); }
  catch (err) { self.postMessage({ id: m.id, error: String((err && err.message) || err) }); }
};
