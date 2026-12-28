// Takes the place of `usocket`, which dbus-next would like to have but doesn't need: it is only
// for passing open files over D-Bus, and Loft never does that. dbus-next tries to load it for
// every connection, and uses Node's own sockets when that fails. So it has to fail.
//
// The real one is compiled on installation, with tools full of known vulnerabilities (`request`,
// an old `tar`). In Loft's released packages it failed to compile and was missing (checked in the
// 1.2.0 deb and Flatpak), so those use Node's sockets already. `overrides` in package.json puts
// this in its place.
throw new Error('Loft leaves usocket out: dbus-next uses the sockets of Node instead');
