package pe.mapa.manzanas;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import androidx.webkit.WebViewAssetLoader;

/** Muestra el mapa de manzanas y lotes (carpeta /mapa) dentro de la app. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/assets/index.html";
    private static final int REQ_UBICACION = 7;
    private static final int REQ_ARCHIVO = 8;
    private ValueCallback<Uri[]> fileCallback;
    private String pendingJs;
    private boolean pageReady = false;

    private WebView web;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xFF11191D);
        setContentView(web);

        // Sirve los archivos del mapa como https://appassets.androidplatform.net/assets/...
        // (origen seguro: así funcionan la ubicación, la caché y las descargas de datos).
        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " ManzanasLotes/1.0");

        web.addJavascriptInterface(new Puente(), "AndroidApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (pendingJs != null) { view.evaluateJavascript(pendingJs, null); pendingJs = null; }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost())) return false;
                abrirFuera(u.toString());   // enlaces externos: Google Maps, navegador, etc.
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            /** Botón "Importar KML / KMZ": abre el selector de archivos del teléfono. */
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(i, "Elegir archivo KML o KMZ"), REQ_ARCHIVO);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (tieneUbicacion()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                geoOrigin = origin;
                geoCallback = callback;
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_UBICACION);
            }
        });

        if (state != null) web.restoreState(state);
        else web.loadUrl(START);
        abrirArchivo(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        abrirArchivo(intent);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_ARCHIVO && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    /** "Abrir con" o "Compartir" un .kml / .kmz hacia la app: se pasa a la página para importarlo. */
    private void abrirArchivo(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null) return;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return;
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0 && bo.size() < 30_000_000) bo.write(buf, 0, n);
            String name = "capa";
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
            } catch (Exception ignored) {
            }
            String js = "window.__mzImportB64 && window.__mzImportB64(" + JSONObject.quote(name) + "," + JSONObject.quote(Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP)) + ")";
            if (pageReady) web.evaluateJavascript(js, null); else pendingJs = js;
        } catch (Exception ignored) {
        }
        intent.setAction(Intent.ACTION_MAIN);    // no volver a importarlo al girar la pantalla
    }

    private boolean tieneUbicacion() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_UBICACION && geoCallback != null) {
            geoCallback.invoke(geoOrigin, tieneUbicacion(), false);
            geoCallback = null;
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    /** Atrás: primero cierra la hoja, el panel o la medición; si no hay nada abierto, sale. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.__mzBack && window.__mzBack()) ? 1 : 0", value -> {
            if (!"1".equals(value)) salir();
        });
    }

    @SuppressWarnings("deprecation")
    private void salir() {
        super.onBackPressed();
    }

    private void abrirFuera(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** Funciones del teléfono que la página puede usar (window.AndroidApp). */
    private class Puente {
        @JavascriptInterface
        public void openExternal(final String url) {
            runOnUiThread(() -> abrirFuera(url));
        }

        @JavascriptInterface
        public void share(final String title, final String text) {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_SUBJECT, title);
                i.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(i, "Compartir"));
            });
        }

        /** Plan C para servidores del Estado (*.gob.pe) y la API de Geodir: descarga desde Java y devuelve el texto a la página. */
        @JavascriptInterface
        public void fetchText(final String id, final String url) {
            new Thread(() -> {
                String res;
                boolean ok = false;
                try {
                    URL u = new URL(url);
                    boolean web = "https".equals(u.getProtocol()) || "http".equals(u.getProtocol());
                    boolean permitido = u.getHost().endsWith(".gob.pe") || ("https".equals(u.getProtocol()) && "apis.geodir.co".equals(u.getHost()));
                    if (!web || !permitido) throw new Exception("dirección no permitida");
                    HttpURLConnection c = (HttpURLConnection) u.openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(40000);
                    c.setRequestProperty("User-Agent", "ManzanasLotes/1.0 (Android)");
                    int code = c.getResponseCode();
                    InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int n;
                    while (in != null && (n = in.read(buf)) > 0) bo.write(buf, 0, n);
                    res = bo.toString("UTF-8");
                    ok = code < 400;
                } catch (Exception e) {
                    res = String.valueOf(e.getMessage());
                }
                final String js = "window.__mzNative && window.__mzNative(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(res) + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            }).start();
        }

        @JavascriptInterface
        public void copy(final String text) {
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Coordenadas", text));
            });
        }
    }
}
