use windows::Win32::Foundation::HWND;

pub fn find_top_window() -> anyhow::Result<HWND> {
    let hwnd = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if hwnd.0 == 0_isize {
        return Err(anyhow::anyhow!("No top window found"));
    }
    Ok(hwnd)
}
