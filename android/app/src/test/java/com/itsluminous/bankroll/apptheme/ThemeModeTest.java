package com.itsluminous.bankroll.apptheme;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import androidx.appcompat.app.AppCompatDelegate;

import org.junit.Test;

public class ThemeModeTest {

    @Test
    public void mapsTheThreeChoicesToNightModes() {
        assertEquals(Integer.valueOf(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM), ThemeMode.nightMode("system"));
        assertEquals(Integer.valueOf(AppCompatDelegate.MODE_NIGHT_NO), ThemeMode.nightMode("light"));
        assertEquals(Integer.valueOf(AppCompatDelegate.MODE_NIGHT_YES), ThemeMode.nightMode("dark"));
    }

    @Test
    public void mapsTheChoicesToApplicationNightModes() {
        assertEquals(android.app.UiModeManager.MODE_NIGHT_AUTO, ThemeMode.applicationNightMode("system"));
        assertEquals(android.app.UiModeManager.MODE_NIGHT_NO, ThemeMode.applicationNightMode("light"));
        assertEquals(android.app.UiModeManager.MODE_NIGHT_YES, ThemeMode.applicationNightMode("dark"));
    }

    @Test
    public void refusesAnythingElse() {
        assertNull(ThemeMode.nightMode(null));
        assertNull(ThemeMode.nightMode(""));
        assertNull(ThemeMode.nightMode("DARK"));
        assertNull(ThemeMode.nightMode("auto"));
    }
}
