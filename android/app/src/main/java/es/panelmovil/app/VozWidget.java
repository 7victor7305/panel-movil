package es.panelmovil.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Widget «Hablar» de la pantalla de inicio (1 × 1). Al tocarlo abre la app con
 * panelmovil://voz?pc=<id del ordenador>, que solo enciende el micro: nunca ejecuta nada por sí mismo.
 * El enlace lleva únicamente identificadores (nada de claves). Con el móvil bloqueado, Android pide
 * desbloquear antes de abrir la app (no se intenta saltar).
 *
 * Lo que enseña (nombre del asistente y de los ordenadores) lo guarda la app con WidgetPlugin.update
 * en unas preferencias propias: solo ids y nombres.
 */
public class VozWidget extends AppWidgetProvider {

    static final String PREFS = "panel_widget";
    static final String HEX16 = "^[0-9a-f]{16}$";

    protected int layout() { return R.layout.widget_voz; }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) draw(ctx, mgr, id, layout());
    }

    @Override
    public void onDeleted(Context ctx, int[] ids) {
        SharedPreferences.Editor e = prefs(ctx).edit();
        for (int id : ids) e.remove("w_" + id);
        e.apply();
    }

    static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** Los ordenadores emparejados en el móvil: [{id, name}] */
    static JSONArray computers(Context ctx) {
        try { return new JSONArray(prefs(ctx).getString("computers", "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    static String nameOf(Context ctx, String id) {
        JSONArray list = computers(ctx);
        for (int i = 0; i < list.length(); i++) {
            JSONObject c = list.optJSONObject(i);
            if (c != null && id.equals(c.optString("id"))) return c.optString("name", "");
        }
        return null;
    }

    static void draw(Context ctx, AppWidgetManager mgr, int id, int layout) {
        SharedPreferences p = prefs(ctx);
        String pc = p.getString("w_" + id, ""); // "" = el último que se usó
        String pcName = pc.isEmpty() ? null : nameOf(ctx, pc);
        if (pcName == null) { // el último usado (o el elegido ya no está en el móvil)
            pc = "";
            String cur = p.getString("current", "");
            pcName = cur.isEmpty() ? null : nameOf(ctx, cur);
            if (pcName == null) pcName = computers(ctx).length() == 0 ? "Sin ordenador vinculado" : "El último que usaste";
        }
        String nombre = p.getString("nombre", "Panel");

        RemoteViews v = new RemoteViews(ctx.getPackageName(), layout);
        v.setTextViewText(R.id.widget_name, nombre);
        if (layout == R.layout.widget_voz_ancho) v.setTextViewText(R.id.widget_pc, pcName);
        v.setContentDescription(R.id.widget_root, "Hablar con " + nombre + " (" + pcName + ")");

        Uri uri = Uri.parse(pc.isEmpty() ? "panelmovil://voz" : "panelmovil://voz?pc=" + pc);
        Intent open = new Intent(Intent.ACTION_VIEW, uri, ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.widget_root, pi);
        mgr.updateAppWidget(id, v);
    }

    /** Vuelve a pintar todos los widgets (de los dos tamaños) */
    static void refreshAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        for (int id : mgr.getAppWidgetIds(new ComponentName(ctx, VozWidget.class))) draw(ctx, mgr, id, R.layout.widget_voz);
        for (int id : mgr.getAppWidgetIds(new ComponentName(ctx, VozWidgetAncho.class))) draw(ctx, mgr, id, R.layout.widget_voz_ancho);
    }
}
