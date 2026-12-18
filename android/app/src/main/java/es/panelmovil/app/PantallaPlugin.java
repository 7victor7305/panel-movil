package es.panelmovil.app;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * «Pantalla» a pantalla completa: girar el móvil a horizontal mientras se mira, y volver a lo normal al salir.
 * (Las barras del sistema las esconde SystemBars, que ya viene con Capacitor.)
 * Capacitor no trae nada para girar la pantalla y la web no puede dentro de la app: por eso esta pieza tan pequeña.
 */
@CapacitorPlugin(name = "PanelPantalla")
public class PantallaPlugin extends Plugin {

    /** mode: "landscape" (horizontal, en cualquiera de los dos sentidos según se sujete) o "auto" (lo normal). */
    @PluginMethod
    public void orientation(PluginCall call) {
        String mode = call.getString("mode", "auto");
        Activity act = getActivity();
        if (act == null) { call.resolve(); return; }
        int value = "landscape".equals(mode)
            ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        act.runOnUiThread(() -> {
            act.setRequestedOrientation(value);
            call.resolve();
        });
    }
}
