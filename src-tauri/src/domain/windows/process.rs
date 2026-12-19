use async_trait::async_trait;

#[async_trait]
pub trait ProcessWindows {
    fn save_window_screenshot(&self, hwnd: isize, filepath: &str) -> anyhow::Result<()>;
    fn save_fullscreen_screenshot(&self, filepath: &str) -> anyhow::Result<image::RgbaImage>;
    #[allow(dead_code)]
    fn save_top_window_screenshot(&self, filepath: &str) -> anyhow::Result<()>;
    #[allow(dead_code)]
    fn get_top_window_name(&self) -> anyhow::Result<String>;
}
