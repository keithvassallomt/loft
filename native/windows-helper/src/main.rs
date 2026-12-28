//! What Loft needs from Windows that Electron doesn't offer: whether Do Not Disturb is on, which
//! window is in front, and starting at login for the version from the Microsoft Store.
//!
//! Loft starts this program and talks to it in lines of text (src/main/platform/windows/helper.ts).
//!
//! It says, at the start and at every change:
//!   dnd on | dnd off | dnd unknown
//! It is asked:
//!   startup read | startup enable | startup disable
//! and answers each of those with one line, saying how things are now:
//!   startup enabled | startup disabled | startup blocked | startup unavailable
//! It is also asked:
//!   front
//! and answers with the handle of the window in front, or 0 while there is none:
//!   front 132276
//!
//! It ends when Loft does, because that closes its input.

// Without this, Windows opens a black console window for it.
#![windows_subsystem = "windows"]

use std::io::{self, BufRead, Write};

use windows::core::{IInspectable, Result, HSTRING};
use windows::ApplicationModel::{StartupTask, StartupTaskState};
use windows::Foundation::TypedEventHandler;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
use windows::UI::Notifications::{
    ToastNotificationManager, ToastNotificationManagerForUser, ToastNotificationMode,
};

/// The name of the startup entry in the package's manifest.
const STARTUP_TASK: &str = "LoftStartup";

fn say(line: &str) {
    let mut out = io::stdout().lock();
    if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
        // Nobody is listening: Loft has gone.
        std::process::exit(0);
    }
}

fn dnd(manager: &ToastNotificationManagerForUser) -> &'static str {
    match manager.NotificationMode() {
        Ok(ToastNotificationMode::Unrestricted) => "dnd off",
        // Do Not Disturb, whether it lets priority notifications or only alarms through.
        Ok(_) => "dnd on",
        Err(_) => "dnd unknown",
    }
}

/// Reports Do Not Disturb now and at every change, for as long as the result is kept.
fn watch_dnd() -> Result<ToastNotificationManagerForUser> {
    let manager = ToastNotificationManager::GetDefault()?;
    // Listen first, so that a change in between is not missed.
    manager.NotificationModeChanged(&TypedEventHandler::<
        ToastNotificationManagerForUser,
        IInspectable,
    >::new(|manager, _| {
        if let Some(manager) = manager.as_ref() {
            say(dnd(manager));
        }
        Ok(())
    }))?;
    say(dnd(&manager));
    Ok(manager)
}

fn startup(command: &str) -> Result<&'static str> {
    // Fails outside a package, where Loft uses the registry instead.
    let task = StartupTask::GetAsync(&HSTRING::from(STARTUP_TASK))?.join()?;
    match command {
        "enable" => {
            task.RequestEnableAsync()?.join()?;
        }
        "disable" => task.Disable()?,
        _ => {}
    }
    Ok(match task.State()? {
        StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy => "enabled",
        // Once the user or the company has said no, only they can take it back.
        StartupTaskState::DisabledByUser | StartupTaskState::DisabledByPolicy => "blocked",
        _ => "disabled",
    })
}

fn main() {
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }

    let _watching = watch_dnd().map_err(|_| say("dnd unknown"));

    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { return };
        if let Some(command) = line.trim().strip_prefix("startup ") {
            say(&format!("startup {}", startup(command).unwrap_or("unavailable")));
        } else if line.trim() == "front" {
            // Handles are 32 bits long, in 64-bit programs too.
            say(&format!("front {}", unsafe { GetForegroundWindow() }.0 as usize as u32));
        }
    }
}
