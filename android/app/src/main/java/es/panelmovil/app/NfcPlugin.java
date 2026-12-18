package es.panelmovil.app;

import android.app.Activity;
import android.content.Intent;
import android.nfc.FormatException;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;

/**
 * Pegatinas NFC: grabar en una pegatina el enlace panelmovil://ejecutar?id=... (registro NDEF de tipo URI,
 * más un registro de aplicación para que siempre la abra esta app).
 * Solo escribe ese enlace: lo comprueba aquí también, por si alguien llamara a esto con otra cosa.
 */
@CapacitorPlugin(name = "PanelNfc")
public class NfcPlugin extends Plugin {

    private static final String LINK = "^panelmovil://ejecutar\\?id=[a-z0-9]{4,40}$";
    private PluginCall waiting = null; // la escritura que espera una pegatina
    private NdefMessage message = null;

    private NfcAdapter adapter() {
        return NfcAdapter.getDefaultAdapter(getContext());
    }

    /** ¿Tiene NFC el móvil? ¿Está encendido? */
    @PluginMethod
    public void status(PluginCall call) {
        NfcAdapter a = adapter();
        JSObject r = new JSObject();
        r.put("supported", a != null);
        r.put("enabled", a != null && a.isEnabled());
        call.resolve(r);
    }

    /** Abre los ajustes de NFC del móvil (para encenderlo). */
    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_NFC_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_WIRELESS_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(i);
        }
        call.resolve();
    }

    /** Espera a que se acerque una pegatina y graba el enlace. Contesta { ok } o { ok:false, error }. */
    @PluginMethod
    public void write(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.matches(LINK)) { call.reject("Enlace no válido", "bad_link"); return; }
        NfcAdapter a = adapter();
        if (a == null) { done(call, "no_nfc"); return; }
        if (!a.isEnabled()) { done(call, "nfc_off"); return; }
        if (waiting != null) finish(false, "cancelled");
        message = new NdefMessage(new NdefRecord[] {
            NdefRecord.createUri(url),
            NdefRecord.createApplicationRecord(getContext().getPackageName()),
        });
        waiting = call;
        call.setKeepAlive(false);
        getBridge().saveCall(call);
        startReader();
    }

    /** Dejar de esperar la pegatina. */
    @PluginMethod
    public void cancel(PluginCall call) {
        finish(false, "cancelled");
        call.resolve();
    }

    private void startReader() {
        Activity act = getActivity();
        NfcAdapter a = adapter();
        if (act == null || a == null || waiting == null) return;
        int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F
            | NfcAdapter.FLAG_READER_NFC_V;
        act.runOnUiThread(() -> {
            try { a.enableReaderMode(act, this::onTag, flags, null); } catch (Exception e) { finish(false, "io"); }
        });
    }

    private void stopReader() {
        Activity act = getActivity();
        NfcAdapter a = adapter();
        if (act == null || a == null) return;
        act.runOnUiThread(() -> {
            try { a.disableReaderMode(act); } catch (Exception e) { /* ya estaba parado */ }
        });
    }

    // Llega en un hilo aparte cuando se acerca una pegatina
    private void onTag(Tag tag) {
        NdefMessage msg = message;
        if (waiting == null || msg == null) return;
        String error = null;
        Ndef ndef = Ndef.get(tag);
        try {
            if (ndef != null) {
                ndef.connect();
                if (!ndef.isWritable()) error = "readonly";
                else if (ndef.getMaxSize() < msg.toByteArray().length) error = "too_small";
                else ndef.writeNdefMessage(msg);
            } else {
                NdefFormatable f = NdefFormatable.get(tag);
                if (f == null) error = "not_ndef";
                else { f.connect(); f.format(msg); try { f.close(); } catch (IOException e) { /* nada */ } }
            }
        } catch (IOException | FormatException e) {
            error = "io"; // casi siempre: se ha apartado la pegatina demasiado pronto
        } catch (Exception e) {
            error = "io";
        } finally {
            if (ndef != null) { try { ndef.close(); } catch (IOException e) { /* nada */ } }
        }
        finish(error == null, error);
    }

    private synchronized void finish(boolean ok, String error) {
        PluginCall call = waiting;
        waiting = null;
        message = null;
        stopReader();
        if (call == null) return;
        JSObject r = new JSObject();
        r.put("ok", ok);
        if (!ok) r.put("error", error);
        call.resolve(r);
        getBridge().releaseCall(call);
    }

    private void done(PluginCall call, String error) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", error);
        call.resolve(r);
    }

    // El modo «esperar pegatina» solo funciona con la app delante: se para al salir y se retoma al volver
    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (waiting != null) stopReader();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (waiting != null) {
            NfcAdapter a = adapter();
            if (a == null || !a.isEnabled()) finish(false, "nfc_off"); else startReader();
        }
    }
}
