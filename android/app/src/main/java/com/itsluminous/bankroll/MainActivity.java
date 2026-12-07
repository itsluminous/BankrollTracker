package com.itsluminous.bankroll;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import com.itsluminous.bankroll.bankwebview.BankWebViewPlugin;
import com.itsluminous.bankroll.screenawake.ScreenAwakePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge is created.
        registerPlugin(BankWebViewPlugin.class);
        registerPlugin(ScreenAwakePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
