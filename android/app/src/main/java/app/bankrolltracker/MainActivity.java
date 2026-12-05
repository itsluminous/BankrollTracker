package app.bankrolltracker;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import app.bankrolltracker.bankwebview.BankWebViewPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge is created.
        registerPlugin(BankWebViewPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
