package computer.ci.meta.twa;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.app.Notification;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Binder;
import android.os.Bundle;
import android.support.customtabs.trusted.ITrustedWebActivityService;
import androidx.browser.trusted.Token;
import com.meta.androidbrowserhelper.horizonpermissions.PermissionRequestActivity;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowPackageManager;

/** Exercise the pinned AndroidX binder and Meta handler with a synthetic browser. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class ScenePermissionServiceTest {
    private static final String SCENE = "com.oculus.permission.USE_SCENE";
    private static final String HAND = "com.oculus.permission.HAND_TRACKING";
    private ScenePermissionService service;
    private ITrustedWebActivityService browser;

    @Before public void bind() {
        service = Robolectric.buildService(ScenePermissionService.class).create().get();
        browser = ITrustedWebActivityService.Stub.asInterface(service.onBind(new Intent()));
    }

    private void installBrowser(byte signer) {
        PackageInfo app = new PackageInfo();
        app.packageName = "example.browser";
        // Robolectric lacks PackageManager.hasSigningCertificate. Use two synthetic signers
        // so AndroidX validates the package and exact signer set through SigningInfo.
        app.signingInfo = new SigningInfo();
        shadowOf(app.signingInfo).setSignatures(new Signature[]{
                new Signature(new byte[]{1, 2, 3}), new Signature(new byte[]{4, 5, signer})});
        ShadowPackageManager packages = shadowOf(service.getPackageManager());
        packages.installPackage(app);
        packages.setPackagesForCallingUid(app.packageName);
    }

    private void trustBrowser() {
        installBrowser((byte) 6);
        Token token = Token.create("example.browser", service.getPackageManager());
        assertNotNull(token);
        service.getTokenStore().store(token);
    }

    private Bundle request(String names) {
        Bundle args = new Bundle();
        args.putString("permissionsNames", names);
        return args;
    }

    @Test public void unverifiedCallerCannotRequestSceneAccess() {
        assertThrows(SecurityException.class,
                () -> browser.extraCommand("requestPermissions", request(SCENE), new Binder()));
        assertNull(shadowOf(service.getApplication()).getNextStartedActivity());
    }

    @Test public void aDifferentSignerCannotReuseTheStoredBrowserIdentity() {
        trustBrowser();
        installBrowser((byte) 7);
        assertThrows(SecurityException.class,
                () -> browser.extraCommand("requestPermissions", request(SCENE), new Binder()));
        assertNull(shadowOf(service.getApplication()).getNextStartedActivity());
    }

    @Test public void verifiedBrowserOnlyOpensThePrivatePermissionActivity() throws Exception {
        trustBrowser();
        for (String names : new String[]{SCENE, HAND, SCENE + "," + HAND, HAND + "," + SCENE}) {
            Bundle reply = browser.extraCommand("requestPermissions", request(names), new Binder());
            assertTrue(reply.getBoolean("success"));
            Intent intent = shadowOf(service.getApplication()).getNextStartedActivity();
            assertEquals(PermissionRequestActivity.class.getName(), intent.getComponent().getClassName());
            assertArrayEquals(names.split(","), intent.getStringArrayExtra("EXTRA_PERMISSIONS"));
        }
    }

    @Test public void rejectsOtherCommandsAndMalformedRequests() throws Exception {
        trustBrowser();
        for (String command : new String[]{"checkNotificationPermission",
                "getNotificationPermissionRequestPendingIntent", "other"}) {
            assertTrue(browser.extraCommand(command, request(SCENE), new Binder()).isEmpty());
        }
        for (String names : new String[]{null, "", SCENE + ",", HAND + "," + HAND, " " + SCENE,
                "android.permission.CAMERA", "android.permission.RECORD_AUDIO",
                SCENE + ",android.permission.POST_NOTIFICATIONS"}) {
            assertTrue(browser.extraCommand("requestPermissions", request(names), new Binder()).isEmpty());
        }
        assertTrue(browser.extraCommand("requestPermissions", null, new Binder()).isEmpty());
        assertTrue(browser.extraCommand("requestPermissions", request(HAND), null).isEmpty());
        assertNull(shadowOf(service.getApplication()).getNextStartedActivity());
    }

    @Test public void notificationDelegationRemainsOff() {
        assertFalse(service.onAreNotificationsEnabled("example"));
        assertFalse(service.onNotifyNotificationWithChannel("example", 1, new Notification(), "default"));
        service.onCancelNotification("example", 1);
        assertEquals(0, service.onGetActiveNotifications().length);
        assertEquals(ScenePermissionService.SMALL_ICON_NOT_SET, service.onGetSmallIconId());
        assertTrue(service.onGetSmallIconBitmap().isEmpty());
    }
}
