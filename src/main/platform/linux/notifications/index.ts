import { createNotifications, type Notifications, type NotificationsDeps } from '../../../notifications';
import { connectNotificationServer } from './dbus';
import { watchSystemDnd } from './systemDnd';

/** Notifications over D-Bus, with whichever Do Not Disturb source this desktop has. */
export function startNotifications(deps: NotificationsDeps): Promise<Notifications> {
  return createNotifications(deps, {
    connect: () => connectNotificationServer(),
    watchSystemDnd: (onChange) => watchSystemDnd(onChange),
  });
}
