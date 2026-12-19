package es.panelmovil.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import com.getcapacitor.JSArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Puente con el widget «Hablar» y el atajo del icono de la app (public/voz.js lo llama al cambiar algo).
 * Solo guarda nombres e ids de los ordenadores y el nombre del asistente: nunca claves.
 */
@CapacitorPlugin(name = "PanelWidget")
public class WidgetPlugin extends Plugin {

    /** { computers: [{id, name}], current: id, nombre: "Panel" } */
    @PluginMethod
    public void update(PluginCall call) {
        Context ctx = getContext();
        JSONArray clean = new JSONArray();
        try {
            JSArray list = call.getArray("computers", new JSArray());
            for (int i = 0; i < list.length() && i < 20; i++) {
                JSONObject c = list.optJSONObject(i);
                if (c == null || !c.optString("id").matches(VozWidget.HEX16)) continue;
                String name = c.optString("name", "Ordenador");
                clean.put(new JSONObject().put("id", c.optString("id")).put("name", name.length() > 60 ? name.substring(0, 60) : name));
            }
        } catch (Exception ignored) { }
        String current = call.getString("current", "");
        if (current == null || !current.matches(VozWidget.HEX16)) current = "";
        String nombre = call.getString("nombre", "Panel");
        if (nombre == null || nombre.trim().isEmpty()) nombre = "Panel";
        nombre = nombre.trim().length() > 20 ? nombre.trim().substring(0, 20) : nombre.trim();

        VozWidget.prefs(ctx).edit()
            .putString("computers", clean.toString())
            .putString("current", current)
            .putString("nombre", nombre)
            .apply();
        VozWidget.refreshAll(ctx);
        shortcut(ctx, nombre);
        call.resolve();
    }

    /** Mantener pulsado el icono de la app → «Hablar con <nombre>» (lo mismo que el widget, con el último usado) */
    private void shortcut(Context ctx, String nombre) {
        try {
            ShortcutManager sm = ctx.getSystemService(ShortcutManager.class);
            if (sm == null) return;
            String label = "Hablar con " + nombre;
            Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse("panelmovil://voz"), ctx, MainActivity.class);
            ShortcutInfo info = new ShortcutInfo.Builder(ctx, "voz")
                .setShortLabel(label.length() > 25 ? "Hablar" : label)
                .setLongLabel(label)
                .setIcon(Icon.createWithResource(ctx, R.mipmap.ic_shortcut_voz))
                .setIntent(open)
                .build();
            sm.setDynamicShortcuts(Collections.singletonList(info));
        } catch (Exception ignored) { } // algunos lanzadores no tienen atajos: no pasa nada
    }
}
