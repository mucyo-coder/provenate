//! Raw WebAssembly ABI for the Provenate verifier.
//!
//! There is no `wasm-bindgen` here on purpose. The entire surface is "take these
//! file bytes, return the JSON the CLI would print" — two allocations and one
//! call. Bindgen would add a build step, a generated glue file and a version to
//! keep in step with the toolchain, for no gain at this size.
//!
//! Memory contract, implemented on the other side by `site/check/provenate.js`:
//!
//! 1. `pv_alloc(n) -> ptr`, then JS copies the file into `[ptr, ptr + n)`
//! 2. `pv_verify(ptr, n) -> ptr` to `[u32 little-endian length][UTF-8 JSON]`
//! 3. `pv_free` on both buffers
//!
//! Every verdict is produced by `provenate_verify::verify`, the same function
//! the command-line verifier calls. The browser and the CLI are one
//! implementation compiled twice, so they cannot drift into disagreeing — which
//! for a tool whose only product is a trustworthy verdict is the whole point.

use std::alloc::{alloc, dealloc, Layout};

/// Byte buffers, aligned to 1. `max(1)` because a zero-sized layout is undefined
/// behaviour to allocate, and an empty file is a thing a user can drop on a page.
fn layout(n: usize) -> Layout {
    Layout::from_size_align(n.max(1), 1).expect("a byte layout is always valid")
}

/// Reserve `n` bytes for JS to write a file into.
#[no_mangle]
pub extern "C" fn pv_alloc(n: usize) -> *mut u8 {
    unsafe { alloc(layout(n)) }
}

/// Release a buffer obtained from `pv_alloc` or returned by `pv_verify`.
///
/// # Safety
/// `ptr` must come from this module and `n` must be the length it was created
/// with: for a `pv_verify` result that is `4 + json.len()`.
#[no_mangle]
pub unsafe extern "C" fn pv_free(ptr: *mut u8, n: usize) {
    if !ptr.is_null() {
        dealloc(ptr, layout(n));
    }
}

/// Verify an image already written into linear memory.
///
/// Returns a pointer to `[u32 little-endian length][UTF-8 JSON]`. The JSON is
/// either a full `provenate_verify::Report` or `{"error": "..."}` when the file
/// could not be read as an image at all.
///
/// # Safety
/// `[ptr, ptr + n)` must be initialised and stay valid for the call.
#[no_mangle]
pub unsafe extern "C" fn pv_verify(ptr: *const u8, n: usize) -> *mut u8 {
    let bytes = std::slice::from_raw_parts(ptr, n);

    // Empty, like the CLI with no `--trust` flag: the absence of a trust list
    // means "no opinion on signers", not "this signer is untrusted".
    let trust = provenate_core::manifest::TrustList::default();

    let json = match provenate_verify::verify(bytes, &trust) {
        Ok(report) => serde_json::to_string(&report).unwrap_or_else(|e| error_json(&e.to_string())),
        Err(e) => error_json(&e.to_string()),
    };

    emit(&json)
}

fn error_json(message: &str) -> String {
    serde_json::json!({ "error": message }).to_string()
}

/// Copy a string into a freshly allocated length-prefixed buffer for JS to read.
fn emit(json: &str) -> *mut u8 {
    let body = json.as_bytes();
    let total = 4 + body.len();
    let out = pv_alloc(total);
    unsafe {
        let len = (body.len() as u32).to_le_bytes();
        std::ptr::copy_nonoverlapping(len.as_ptr(), out, 4);
        std::ptr::copy_nonoverlapping(body.as_ptr(), out.add(4), body.len());
    }
    out
}
