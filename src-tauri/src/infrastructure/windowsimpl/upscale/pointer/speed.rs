use super::Layout;
use anyhow::{ensure, Result};
use windows::Win32::UI::WindowsAndMessaging::{
    SystemParametersInfoW, SPI_GETMOUSE, SPI_GETMOUSESPEED, SPI_SETMOUSESPEED,
};

fn current_speed() -> Result<i32> {
    let mut value = 0i32;
    unsafe {
        SystemParametersInfoW(
            SPI_GETMOUSESPEED,
            0,
            Some(std::ptr::addr_of_mut!(value).cast()),
            Default::default(),
        )?;
    }
    ensure!((1..=20).contains(&value), "invalid Windows mouse speed");
    Ok(value)
}

fn acceleration_enabled() -> Result<bool> {
    let mut params = [0i32; 3];
    unsafe {
        SystemParametersInfoW(
            SPI_GETMOUSE,
            0,
            Some(params.as_mut_ptr().cast()),
            Default::default(),
        )?;
    }
    Ok(params[2] != 0)
}

fn set_speed(speed: i32) -> Result<()> {
    // SPI_SETMOUSESPEED takes the value itself, not a pointer to the value.
    // Flags stay zero: never write the user profile or broadcast a settings change.
    unsafe {
        SystemParametersInfoW(
            SPI_SETMOUSESPEED,
            0,
            Some(speed as usize as *mut _),
            Default::default(),
        )?;
    }
    Ok(())
}

// With enhanced pointer precision disabled, the Windows slider has three
// different step sizes. Measure gain in units of 1/32 to keep ties exact.
fn gain(speed: i32, accelerated: bool) -> i64 {
    if accelerated {
        return i64::from(speed);
    }
    match speed {
        1..=3 => 1 << (speed - 1),
        4..=10 => 4 * i64::from(speed - 2),
        _ => 8 * i64::from(speed - 6),
    }
}

fn compensated_speed(layout: &Layout, original: i32, accelerated: bool) -> i32 {
    let src = layout.client;
    let dst = layout.content;
    let w = i64::from(src.right - src.left);
    let h = i64::from(src.bottom - src.top);
    // Average the two actual output scales, excluding letterboxing. Compare
    // displayed motion at all 20 steps, preferring the higher step on a tie.
    let scale = i64::from(dst.right - dst.left) * h + i64::from(dst.bottom - dst.top) * w;
    let target = gain(original, accelerated) * 2 * w * h;
    (1..=20)
        .rev()
        .min_by_key(|&speed| (gain(speed, accelerated) * scale - target).abs())
        .unwrap()
}

pub(super) struct Adjustment {
    original: i32,
    applied: i32,
}

impl Adjustment {
    pub(super) fn apply(layout: &Layout) -> Result<Option<Self>> {
        let original = current_speed()?;
        let applied = compensated_speed(layout, original, acceleration_enabled()?);
        if applied == original {
            return Ok(None);
        }
        set_speed(applied)?;
        Ok(Some(Self { original, applied }))
    }

    fn restore_value(&self, current: i32) -> Option<i32> {
        // A user or another application may have changed the speed meanwhile.
        (current == self.applied).then_some(self.original)
    }

    pub(super) fn restore(self) -> Result<()> {
        if let Some(original) = self.restore_value(current_speed()?) {
            set_speed(original)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::RECT;

    fn layout(src: (i32, i32), screen: (i32, i32)) -> Layout {
        let rect = |(right, bottom)| RECT {
            right,
            bottom,
            ..Default::default()
        };
        Layout::fit(rect(screen), rect(src)).unwrap()
    }

    #[test]
    fn two_times_scaling_preserves_displayed_motion_in_both_modes() {
        let l = layout((1920, 1080), (3840, 2160));
        assert_eq!(compensated_speed(&l, 10, false), 6);
        assert_eq!(compensated_speed(&l, 10, true), 5);
        assert_eq!(compensated_speed(&l, 14, false), 10);
        assert_eq!(compensated_speed(&l, 11, true), 6);
    }

    #[test]
    fn fractional_scale_uses_image_dimensions_without_black_bars() {
        let l = layout((800, 600), (2560, 1080));
        assert_eq!(compensated_speed(&l, 10, false), 6);
        assert_eq!(compensated_speed(&l, 10, true), 6);
        let l = layout((800, 450), (1920, 1080));
        assert_eq!(compensated_speed(&l, 10, false), 5);
        assert_eq!(compensated_speed(&l, 10, true), 4);
    }

    #[test]
    fn keeps_unscaled_speed_and_clamps_at_both_ends() {
        let same = layout((1280, 720), (1280, 800));
        let up = layout((640, 360), (3840, 2160));
        let down = layout((3840, 2160), (1920, 1080));
        for acceleration in [false, true] {
            for speed in 1..=20 {
                assert_eq!(compensated_speed(&same, speed, acceleration), speed);
            }
            assert_eq!(compensated_speed(&up, 1, acceleration), 1);
            assert_eq!(compensated_speed(&down, 20, acceleration), 20);
        }
    }

    #[test]
    fn restores_our_speed_only() {
        let change = Adjustment {
            original: 10,
            applied: 6,
        };
        assert_eq!(change.restore_value(6), Some(10));
        assert_eq!(change.restore_value(8), None);
        assert_eq!(change.restore_value(10), None);
    }
}
