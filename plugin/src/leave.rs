//! Leaving without holding up the host. Waiting for a thread with no limit can freeze a DAW for
//! good: on Windows a thread can't finish while the system is loading or unloading a library, and
//! that may be the very moment the host takes the plug-in down. So threads are told to stop, given
//! a moment, and otherwise left to finish alone, which is safe because the library stays loaded.
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// The most the host is ever kept waiting
const PATIENCE: Duration = Duration::from_millis(400);

/// Keeps the library in memory until the program ends, so no thread loses its code from under it
#[cfg(windows)]
pub fn stay_loaded() {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleExW(flags: u32, address: *const c_void, module: *mut *mut c_void) -> i32;
    }
    const PIN: u32 = 1;
    const FROM_ADDRESS: u32 = 4;
    let mut module = std::ptr::null_mut();
    unsafe { GetModuleHandleExW(PIN | FROM_ADDRESS, stay_loaded as *const () as *const c_void, &mut module) };
}
#[cfg(not(windows))]
pub fn stay_loaded() {}

/// Waits a moment for a thread that has been told to stop
pub fn part(thread: JoinHandle<()>) {
    let from = Instant::now();
    // Asks whether its work is over, which unlike joining doesn't need the system's say
    while !thread.is_finished() && from.elapsed() < PATIENCE {
        std::thread::sleep(Duration::from_millis(2));
    }
    // Elsewhere the library can still be unloaded, so a finished thread is seen all the way out
    #[cfg(not(windows))]
    if thread.is_finished() {
        let _ = thread.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stuck_thread_never_holds_up_the_host() {
        let from = Instant::now();
        part(std::thread::spawn(|| std::thread::sleep(Duration::from_secs(5))));
        assert!(from.elapsed() < Duration::from_secs(2));
        let from = Instant::now();
        part(std::thread::spawn(|| {}));
        assert!(from.elapsed() < Duration::from_millis(300));
    }
}
