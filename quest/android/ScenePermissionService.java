package computer.ci.meta.twa;

import android.app.Notification;
import android.os.BadParcelableException;
import android.os.Bundle;
import android.os.Parcelable;
import androidx.browser.trusted.TrustedWebActivityCallbackRemote;
import com.meta.androidbrowserhelper.horizonpermissions.PermissionRequestExtraCommandHandler;
import com.meta.androidbrowserhelper.trusted.DelegationService;

/** Let the verified TWA browser request the two declared permissions. Android decides grants. */
public final class ScenePermissionService extends DelegationService {
    private static final String SCENE = "com.oculus.permission.USE_SCENE";
    private static final String HAND = "com.oculus.permission.HAND_TRACKING";

    // Keep AndroidX's final binder and Meta's provider token store. Do not forward extra commands
    // to the base service, which also handles notification permission requests.
    @Override
    public Bundle onExtraCommand(String command, Bundle args, TrustedWebActivityCallbackRemote callback) {
        if (!"requestPermissions".equals(command) || args == null || callback == null) return Bundle.EMPTY;
        String names;
        try {
            names = args.getString("permissionsNames");
        } catch (BadParcelableException malformed) {
            return Bundle.EMPTY;
        }
        if (!SCENE.equals(names) && !HAND.equals(names)
                && !(SCENE + "," + HAND).equals(names) && !(HAND + "," + SCENE).equals(names)) {
            return Bundle.EMPTY;
        }
        Bundle request = new Bundle();
        request.putString("permissionsNames", names);
        return new PermissionRequestExtraCommandHandler().handleExtraCommand(this, command, request, callback);
    }

    @Override public boolean onAreNotificationsEnabled(String channel) { return false; }
    @Override public boolean onNotifyNotificationWithChannel(String tag, int id, Notification n, String channel) {
        return false;
    }
    @Override public void onCancelNotification(String tag, int id) {}
    @Override public Parcelable[] onGetActiveNotifications() { return new Parcelable[0]; }
    @Override public int onGetSmallIconId() { return SMALL_ICON_NOT_SET; }
    @Override public Bundle onGetSmallIconBitmap() { return Bundle.EMPTY; }
}
