package es.panelmovil.app;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Typeface;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Al poner el widget (o en «Ajustes del widget»): con varios ordenadores, ¿con cuál hablará?
 * («El último que usé» o uno concreto). Con uno o ninguno no pregunta nada.
 */
public class VozWidgetConfig extends Activity {

    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Bundle extras = getIntent() != null ? getIntent().getExtras() : null;
        if (extras != null) widgetId = extras.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        setResult(RESULT_CANCELED, result()); // si se sale con «atrás», el widget no se pone
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return; }

        JSONArray list = VozWidget.computers(this);
        if (list.length() <= 1) { choose(""); return; }

        int pad = dp(24);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, dp(40), pad, pad);

        TextView title = new TextView(this);
        title.setText("¿Con qué ordenador hablará este widget?");
        title.setTextColor(getColor(R.color.pm_texto));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        box.addView(title);

        TextView sub = new TextView(this);
        sub.setText("Se puede cambiar luego manteniendo pulsado el widget.");
        sub.setTextColor(getColor(R.color.pm_apagado));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        sub.setPadding(0, dp(8), 0, dp(20));
        box.addView(sub);

        box.addView(option("El último que usé", ""));
        for (int i = 0; i < list.length(); i++) {
            JSONObject c = list.optJSONObject(i);
            if (c == null || !c.optString("id").matches(VozWidget.HEX16)) continue;
            box.addView(option(c.optString("name", "Ordenador"), c.optString("id")));
        }

        ScrollView scroll = new ScrollView(this);
        scroll.addView(box);
        setContentView(scroll);
    }

    private Button option(String label, String pc) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(label);
        b.setTextColor(getColor(R.color.pm_texto));
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        b.setPadding(dp(20), 0, dp(20), 0);
        b.setBackgroundResource(R.drawable.widget_btn);
        b.setStateListAnimator(null);
        b.setMinHeight(dp(60));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(12);
        b.setLayoutParams(lp);
        b.setOnClickListener((v) -> choose(pc));
        return b;
    }

    private void choose(String pc) {
        VozWidget.prefs(this).edit().putString("w_" + widgetId, pc).apply();
        VozWidget.refreshAll(this);
        setResult(RESULT_OK, result());
        finish();
    }

    private Intent result() { return new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId); }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
