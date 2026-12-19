package es.panelmovil.app;

import android.content.Intent;
import android.nfc.NfcAdapter;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NfcPlugin.class); // pegatinas NFC (NfcPlugin.java)
        registerPlugin(PantallaPlugin.class); // girar a horizontal en «Pantalla» a pantalla completa
        registerPlugin(WidgetPlugin.class); // widget «Hablar» y atajo del icono (VozWidget.java)
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    // Al acercar una pegatina con panelmovil://ejecutar?id=..., Android avisa con NDEF_DISCOVERED.
    // Se pasa como un enlace normal (VIEW) para que llegue a la web igual que cualquier panelmovil://
    @Override
    protected void onNewIntent(Intent intent) {
        if (intent != null && NfcAdapter.ACTION_NDEF_DISCOVERED.equals(intent.getAction()) && intent.getData() != null) {
            intent.setAction(Intent.ACTION_VIEW);
        }
        super.onNewIntent(intent);
    }
}
