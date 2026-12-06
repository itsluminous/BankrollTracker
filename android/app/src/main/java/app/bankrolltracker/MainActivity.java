package app.bankrolltracker;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import app.bankrolltracker.bankwebview.BankWebViewPlugin;
import app.bankrolltracker.screenawake.ScreenAwakePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge is created.
        registerPlugin(BankWebViewPlugin.class);
        registerPlugin(ScreenAwakePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
