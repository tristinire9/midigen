//! The way in for a DAW. This is what `nice_export_vst3!` writes, with one addition: Midigen Mix
//! also gets to meet the host's component handler, which is where Studio One answers questions
//! about the channel. The framework keeps that to itself.
use crate::Midigen;
use crate::desk::{self, Strip};
use crate::ear::Ear;
use nice_plug::wrapper::setup_logger;
use nice_plug::wrapper::vst3::vst3::Steinberg::Vst::IEditController;
use nice_plug::wrapper::vst3::vst3::Steinberg::{
    FIDString, FUnknown, IPluginFactory, IPluginFactory2, IPluginFactory2Trait, IPluginFactory3, IPluginFactory3Trait, IPluginFactoryTrait, PClassInfo, PClassInfo2, PClassInfoW, PFactoryInfo, TUID, int32,
    kInvalidArgument, kResultOk, tresult,
};
use nice_plug::wrapper::vst3::vst3::{Class, ComWrapper};
use nice_plug::wrapper::vst3::{PluginInfo, Wrapper};
use std::ffi::c_void;
use std::sync::Weak;

/// Functions in IEditController's table, and which of them is setComponentHandler
const TABLE: usize = 18;
const SET_HANDLER: usize = 16;

/// A copy of one object's function table, with setComponentHandler replaced
#[repr(C)]
struct Hook {
    table: [usize; TABLE],
    original: unsafe extern "system" fn(*mut c_void, *mut c_void) -> tresult,
    strip: Weak<Strip>,
}

unsafe extern "system" fn set_handler(this: *mut c_void, handler: *mut c_void) -> tresult {
    let hook = unsafe { &**(this as *mut *const Hook) };
    if let Some(strip) = hook.strip.upgrade() {
        unsafe { strip.meet(handler) };
    }
    unsafe { (hook.original)(this, handler) }
}

/// Puts the hook on one object. The copied table is small, and stays for as long as the program.
unsafe fn listen_in(controller: *mut c_void, strip: Weak<Strip>) {
    let slot = controller as *mut *const [usize; TABLE];
    let mut table = unsafe { **slot };
    let original = unsafe { std::mem::transmute::<usize, unsafe extern "system" fn(*mut c_void, *mut c_void) -> tresult>(table[SET_HANDLER]) };
    table[SET_HANDLER] = set_handler as *const () as usize;
    unsafe { *slot = Box::into_raw(Box::new(Hook { table, original, strip })) as *const [usize; TABLE] };
}

struct Factory([PluginInfo; 2]);

impl Factory {
    fn info(&self, index: int32) -> Option<&PluginInfo> {
        usize::try_from(index).ok().and_then(|i| self.0.get(i))
    }
    unsafe fn fill<T>(&self, index: int32, to: *mut T, with: impl Fn(&PluginInfo) -> T) -> tresult {
        match self.info(index) {
            Some(p) if !to.is_null() => {
                unsafe { to.write(with(p)) };
                kResultOk
            }
            _ => kInvalidArgument,
        }
    }
}

impl Class for Factory {
    type Interfaces = (IPluginFactory, IPluginFactory2, IPluginFactory3);
}

impl IPluginFactoryTrait for Factory {
    unsafe fn getFactoryInfo(&self, info: *mut PFactoryInfo) -> tresult {
        unsafe { self.fill(0, info, |p| p.create_factory_info()) }
    }
    unsafe fn countClasses(&self) -> int32 {
        self.0.len() as int32
    }
    unsafe fn getClassInfo(&self, index: int32, info: *mut PClassInfo) -> tresult {
        unsafe { self.fill(index, info, |p| p.create_class_info()) }
    }
    unsafe fn createInstance(&self, cid: FIDString, iid: FIDString, obj: *mut *mut c_void) -> tresult {
        if cid.is_null() || iid.is_null() || obj.is_null() {
            return kInvalidArgument;
        }
        macro_rules! give {
            ($made:expr) => {{
                let unknown = $made.as_com_ref::<FUnknown>().unwrap().as_ptr();
                unsafe { ((*(*unknown).vtbl).queryInterface)(unknown, iid as *const TUID, obj) }
            }};
        }
        let cid = unsafe { &*(cid as *const [u8; 16]) };
        if cid == self.0[0].cid {
            let made = ComWrapper::new(Wrapper::<Midigen>::new());
            return give!(made);
        }
        if cid == self.0[1].cid {
            let _ = desk::newest();
            let made = ComWrapper::new(Wrapper::<Ear>::new());
            if let (Some(strip), Some(controller)) = (desk::newest(), made.as_com_ref::<IEditController>()) {
                unsafe { listen_in(controller.as_ptr() as *mut c_void, strip) };
            }
            return give!(made);
        }
        kInvalidArgument
    }
}

impl IPluginFactory2Trait for Factory {
    unsafe fn getClassInfo2(&self, index: int32, info: *mut PClassInfo2) -> tresult {
        unsafe { self.fill(index, info, |p| p.create_class_info_2()) }
    }
}

impl IPluginFactory3Trait for Factory {
    unsafe fn getClassInfoUnicode(&self, index: int32, info: *mut PClassInfoW) -> tresult {
        unsafe { self.fill(index, info, |p| p.create_class_info_unicode()) }
    }
    unsafe fn setHostContext(&self, _: *mut FUnknown) -> tresult {
        kResultOk
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn GetPluginFactory() -> *mut c_void {
    let factory = Factory([PluginInfo::for_plugin::<Midigen>(), PluginInfo::for_plugin::<Ear>()]);
    ComWrapper::new(factory).to_com_ptr::<IPluginFactory>().unwrap().into_raw() as *mut c_void
}

fn enter() -> bool {
    crate::leave::stay_loaded();
    setup_logger::<Midigen>();
    setup_logger::<Ear>();
    true
}

#[cfg(target_os = "linux")]
#[unsafe(no_mangle)]
pub extern "C" fn ModuleEntry(_: *mut c_void) -> bool {
    enter()
}
#[cfg(target_os = "linux")]
#[unsafe(no_mangle)]
pub extern "C" fn ModuleExit() -> bool {
    true
}
#[cfg(target_os = "macos")]
#[unsafe(no_mangle)]
pub extern "C" fn bundleEntry(_: *mut c_void) -> bool {
    enter()
}
#[cfg(target_os = "macos")]
#[unsafe(no_mangle)]
pub extern "C" fn bundleExit() -> bool {
    true
}
#[cfg(target_os = "windows")]
#[unsafe(no_mangle)]
pub extern "system" fn InitDll() -> bool {
    enter()
}
#[cfg(target_os = "windows")]
#[unsafe(no_mangle)]
pub extern "system" fn ExitDll() -> bool {
    true
}
