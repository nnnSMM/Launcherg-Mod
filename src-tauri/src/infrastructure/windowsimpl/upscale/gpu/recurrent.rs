use super::*;
use std::time::{Duration, Instant};

const WEIGHTS: &[u8; 25_984] = include_bytes!("../loop.bin");
const DOUBLE: &[u8; 89_856] = include_bytes!("../loop2.bin");
const DOUBLE_BODY: usize = (432 + 6 * 2304) * 4;
const TILE: u32 = 64;
const STEPS: u32 = 8;
// The 2x model also needs two spatial output stages at each of exits 4 and 8.
const DOUBLE_STAGES: u32 = STEPS + 4;
const MAX_TEXTURE_BYTES: u64 = 800 * 1024 * 1024;

fn texture_bytes(width: u32, height: u32, states: u64, scale: u32) -> u64 {
    width as u64 * height as u64 * (32 * states + 8 + 8 * scale as u64 * scale as u64)
}

#[derive(Clone, Copy)]
struct Tile {
    // Exclusive end, in source pixels. Replaced after convergence.
    area: [u32; 4],
    depth: u32,
}

struct Plan {
    width: u32,
    height: u32,
    cols: u32,
    rows: u32,
    stages: u32,
    max_depth: u32,
    limit: u32,
    tiles: Vec<Tile>,
    jobs: Vec<[u32; 4]>,
}

impl Plan {
    fn new(width: u32, height: u32, scale: u32) -> Self {
        let (cols, rows) = (width.div_ceil(TILE), height.div_ceil(TILE));
        let stages = if scale == 2 { DOUBLE_STAGES } else { STEPS };
        // Retain the first detailed exit on large 2x windows that fit the
        // previous model but cannot hold the second pass's feature maps.
        let max_depth = if scale == 2 && texture_bytes(width, height, 11, scale) > MAX_TEXTURE_BYTES
        {
            stages / 2
        } else {
            stages
        };
        let count = (cols * rows) as usize;
        Self {
            width,
            height,
            cols,
            rows,
            stages,
            max_depth,
            limit: max_depth,
            tiles: vec![
                Tile {
                    area: [0; 4],
                    depth: max_depth
                };
                count
            ],
            jobs: Vec::with_capacity(count),
        }
    }

    fn invalidate(&mut self, [x0, y0, x1, y1]: [u32; 4]) {
        let halo = 1 + STEPS + if self.stages == DOUBLE_STAGES { 2 } else { 0 };
        let left = x0.saturating_sub(halo);
        let top = y0.saturating_sub(halo);
        let right = (x1 + halo).min(self.width);
        let bottom = (y1 + halo).min(self.height);
        for row in top / TILE..bottom.div_ceil(TILE) {
            for col in left / TILE..right.div_ceil(TILE) {
                let tile = &mut self.tiles[(row * self.cols + col) as usize];
                let mut area = [
                    left.max(col * TILE),
                    top.max(row * TILE),
                    right.min((col + 1) * TILE),
                    bottom.min((row + 1) * TILE),
                ];
                if tile.depth < self.limit {
                    for i in 0..2 {
                        area[i] = area[i].min(tile.area[i]);
                        area[i + 2] = area[i + 2].max(tile.area[i + 2]);
                    }
                }
                tile.area = area;
                tile.depth = 0;
            }
        }
    }

    fn ready(&self, i: usize, depth: u32) -> bool {
        if depth <= 1 {
            return true;
        }
        let (x, y) = (i as u32 % self.cols, i as u32 / self.cols);
        (y.saturating_sub(1)..=(y + 1).min(self.rows - 1)).all(|row| {
            (x.saturating_sub(1)..=(x + 1).min(self.cols - 1))
                .all(|col| self.tiles[(row * self.cols + col) as usize].depth >= depth)
        })
    }

    fn next(&mut self, scale: u32) -> u32 {
        // Fresh edits always go first. Otherwise finish the deepest ready
        // regions so repeated blinking cannot starve the distant background.
        self.jobs.clear();
        let mut selected = None;
        for (i, t) in self.tiles.iter().enumerate() {
            if t.depth == 0 {
                selected = Some(0);
                break;
            }
            if t.depth < self.limit && t.depth > selected.unwrap_or(0) && self.ready(i, t.depth) {
                selected = Some(t.depth);
            }
        }
        let Some(depth) = selected else {
            return 0;
        };
        let step = depth + 1;
        for i in 0..self.tiles.len() {
            if self.tiles[i].depth != depth || !self.ready(i, depth) {
                continue;
            }
            let tile = &mut self.tiles[i];
            let [x, y, r, b] = tile.area;
            self.jobs
                .push([x, y, (r - x) | scale << 16, (b - y) | step << 16]);
            tile.depth = step;
        }
        step
    }

    fn pending(&mut self, step: u32, late: bool) -> bool {
        // Keep a common ceiling until the next complete reset. A local edit
        // must never revive a frozen background or read uncomputed states.
        if step == self.stages / 2 && late {
            self.limit = step;
        }
        self.tiles.iter().any(|t| t.depth < self.limit)
    }

    fn begin_frame(&mut self) {
        if self.limit < self.max_depth && self.tiles.iter().all(|t| t.depth == 0) {
            self.limit = self.max_depth;
            self.invalidate([0, 0, self.width, self.height]);
        }
    }
}

pub(super) struct Recurrent {
    plan: Plan,
    scale: u32,
    previous: Texture,
    bounds: Texture,
    readback: ID3D11Texture2D,
    states: Vec<Texture>,
    buffers: [Option<ID3D11Buffer>; 3],
    compare: ID3D11ComputeShader,
    encode: ID3D11ComputeShader,
    advance: ID3D11ComputeShader,
    first: ID3D11ComputeShader,
    decoder: Option<[ID3D11ComputeShader; 2]>,
    changed: Option<Instant>,
    due: Option<Instant>,
    damage: Option<[u32; 4]>,
}

impl Recurrent {
    pub(super) fn new(device: &ID3D11Device, width: u32, height: u32, scale: u32) -> Result<Self> {
        let plan = Plan::new(width, height, scale);
        let states_count = match (scale, plan.max_depth) {
            (2, DOUBLE_STAGES) => 11,
            (2, _) => 6,
            _ => 9,
        };
        let weights: &[u8] = if scale == 2 {
            &DOUBLE[..DOUBLE_BODY]
        } else {
            WEIGHTS
        };
        let bytes = texture_bytes(width, height, states_count, scale);
        ensure!(
            matches!(scale, 2 | 3) && plan.tiles.len() <= 4096 && bytes <= MAX_TEXTURE_BYTES,
            "recurrent state exceeds GPU budget"
        );
        let previous = Texture::new(device, width, height, DXGI_FORMAT_B8G8R8A8_UNORM, 1, false)?;
        let bounds = Texture::new(device, plan.cols, plan.rows, DXGI_FORMAT_R32_UINT, 1, true)?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        let mut readback = None;
        let mut buffers = [None, None, None];
        unsafe {
            bounds.data.GetDesc(&mut desc);
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            device.CreateTexture2D(&desc, None, Some(&mut readback))?;
            let constants = D3D11_BUFFER_DESC {
                ByteWidth: weights.len() as u32,
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                ..Default::default()
            };
            let data = D3D11_SUBRESOURCE_DATA {
                pSysMem: weights.as_ptr().cast(),
                ..Default::default()
            };
            device.CreateBuffer(&constants, Some(&data), Some(&mut buffers[0]))?;
            if scale == 2 {
                // D3D11 permits 64 KiB per constant buffer. Store the four
                // independent spatial heads separately from the shared block.
                let heads = &DOUBLE[DOUBLE_BODY..];
                device.CreateBuffer(
                    &D3D11_BUFFER_DESC {
                        ByteWidth: heads.len() as u32,
                        ..constants
                    },
                    Some(&D3D11_SUBRESOURCE_DATA {
                        pSysMem: heads.as_ptr().cast(),
                        ..Default::default()
                    }),
                    Some(&mut buffers[2]),
                )?;
            }
            let work = D3D11_BUFFER_DESC {
                ByteWidth: (plan.tiles.len() * 16) as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                ..constants
            };
            device.CreateBuffer(&work, None, Some(&mut buffers[1]))?;
        }
        let states = (0..states_count)
            .map(|_| {
                Texture::new(
                    device,
                    width,
                    height,
                    DXGI_FORMAT_R16G16B16A16_FLOAT,
                    4,
                    true,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let shader = |code: &[u8]| -> Result<_> {
            let mut value = None;
            unsafe { device.CreateComputeShader(code, None, Some(&mut value))? };
            value.context("missing recurrent compute shader")
        };
        Ok(Self {
            plan,
            scale,
            previous,
            bounds,
            states,
            buffers,
            readback: readback.context("tile readback")?,
            compare: shader(shader!("compare"))?,
            encode: shader(shader!("encode"))?,
            first: shader(if scale == 2 {
                shader!("first2")
            } else {
                shader!("first")
            })?,
            advance: shader(if scale == 2 {
                shader!("update2")
            } else {
                shader!("advance")
            })?,
            decoder: if scale == 2 {
                Some([shader(shader!("preview2"))?, shader(shader!("decode2"))?])
            } else {
                None
            },
            changed: None,
            due: None,
            damage: None,
        })
    }

    pub(super) fn take_damage(&mut self) -> Option<[u32; 4]> {
        self.damage.take()
    }

    // Some drivers compile on first dispatch. Do that before WGC can queue
    // a stale frame. All these kernels reject a zero-sized job before any
    // image access. The comparison kernel does not, so it is excluded.
    pub(super) fn prepare(&self, ctx: &ID3D11DeviceContext) -> Result<()> {
        unsafe {
            let work = self.buffers[1].as_ref().context("missing tile buffer")?;
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(work, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut map))?;
            map.pData.cast::<[u32; 4]>().write([0; 4]);
            ctx.Unmap(work, 0);
            ctx.CSSetConstantBuffers(0, Some(&self.buffers));
            for shader in [&self.encode, &self.first, &self.advance]
                .into_iter()
                .chain(self.decoder.iter().flatten())
            {
                ctx.CSSetShader(shader, None);
                ctx.Dispatch(1, 1, 1);
            }
            ctx.Flush();
        }
        Ok(())
    }

    fn changes(
        &mut self,
        ctx: &ID3D11DeviceContext,
        source: Option<ID3D11ShaderResourceView>,
        input: &Texture,
        origin: [u32; 2],
    ) -> Result<Option<[u32; 4]>> {
        let plan = &mut self.plan;
        let mut dirty = [plan.width, plan.height, 0, 0];
        unsafe {
            let work = self.buffers[1].as_ref().context("missing tile buffer")?;
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(work, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut map))?;
            map.pData
                .cast::<[u32; 4]>()
                .write([origin[0], origin[1], plan.width, plan.height]);
            ctx.Unmap(work, 0);
            ctx.CSSetConstantBuffers(1, Some(std::slice::from_ref(&self.buffers[1])));
            ctx.CSSetShader(&self.compare, None);
            ctx.CSSetShaderResources(0, Some(&[source, input.srv.clone()]));
            ctx.CSSetUnorderedAccessViews(0, 1, Some(&self.bounds.uav), None);
            ctx.Dispatch(plan.cols, plan.rows, 1);
            ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
            ctx.CSSetShaderResources(0, Some(&[None, None]));
            // Only the packed rectangles leave GPU memory (960 bytes at 720p).
            ctx.CopyResource(&self.readback, &self.bounds.data);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&self.readback, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            // A cut or fade often fills every tile. Avoid repeatedly merging
            // neighbouring halos and their still-pending regions in that case.
            let full = (0..plan.rows).all(|row| {
                let words = map
                    .pData
                    .cast::<u8>()
                    .add((row * map.RowPitch) as usize)
                    .cast::<u32>();
                (0..plan.cols).all(|col| {
                    let w = (plan.width - col * TILE).min(TILE);
                    let h = (plan.height - row * TILE).min(TILE);
                    *words.add(col as usize) == (1 << 24 | (w - 1) << 12 | (h - 1) << 18)
                })
            });
            if full {
                ctx.Unmap(&self.readback, 0);
                plan.invalidate([0, 0, plan.width, plan.height]);
                return Ok(Some([0, 0, plan.width, plan.height]));
            }
            for row in 0..plan.rows {
                let words = map
                    .pData
                    .cast::<u8>()
                    .add((row * map.RowPitch) as usize)
                    .cast::<u32>();
                for col in 0..plan.cols {
                    let word = *words.add(col as usize);
                    if word == 0 {
                        continue;
                    }
                    let (x, y) = (col * TILE, row * TILE);
                    let rect = [
                        x + (word & 63),
                        y + ((word >> 6) & 63),
                        x + ((word >> 12) & 63) + 1,
                        y + ((word >> 18) & 63) + 1,
                    ];
                    plan.invalidate(rect);
                    for i in 0..2 {
                        dirty[i] = dirty[i].min(rect[i]);
                        dirty[i + 2] = dirty[i + 2].max(rect[i + 2]);
                    }
                }
            }
            ctx.Unmap(&self.readback, 0);
        }
        Ok((dirty[2] > 0).then_some(dirty))
    }

    pub(super) fn accept(
        &mut self,
        ctx: &ID3D11DeviceContext,
        frame: &ID3D11Texture2D,
        crop: &D3D11_BOX,
        input: &mut Texture,
        residual: &Texture,
    ) -> Result<bool> {
        if self.changed.is_none() {
            self.plan
                .invalidate([0, 0, self.plan.width, self.plan.height]);
            unsafe {
                ctx.CopySubresourceRegion(&input.data, 0, 0, 0, 0, frame, 0, Some(crop));
            }
        } else {
            // Compare directly against the capture while it is valid. Only the
            // modified rectangle needs to persist beyond the frame's lifetime.
            let mut view = None;
            unsafe {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                frame.GetDesc(&mut desc);
                if desc.BindFlags & D3D11_BIND_SHADER_RESOURCE.0 as u32 != 0
                    && desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM
                    && desc.ArraySize == 1
                {
                    let _ = ctx
                        .GetDevice()?
                        .CreateShaderResourceView(frame, None, Some(&mut view));
                }
            }
            if view.is_some() {
                let Some([x, y, right, bottom]) =
                    self.changes(ctx, view, input, [crop.left, crop.top])?
                else {
                    return Ok(false);
                };
                let region = D3D11_BOX {
                    left: crop.left + x,
                    top: crop.top + y,
                    right: crop.left + right,
                    bottom: crop.top + bottom,
                    ..*crop
                };
                unsafe {
                    ctx.CopySubresourceRegion(&input.data, 0, x, y, 0, frame, 0, Some(&region));
                }
            } else {
                // Some capture surfaces are only usable as copy sources.
                unsafe {
                    ctx.CopySubresourceRegion(
                        &self.previous.data,
                        0,
                        0,
                        0,
                        0,
                        frame,
                        0,
                        Some(crop),
                    );
                }
                if self
                    .changes(ctx, self.previous.srv.clone(), input, [0, 0])?
                    .is_none()
                {
                    return Ok(false);
                }
                std::mem::swap(input, &mut self.previous);
            }
        }
        self.plan.begin_frame();
        let previous = self.changed.replace(Instant::now());
        let pending = self.due;
        self.refine(ctx, input, residual)?;
        // Bursts and fades reset this quiet period, leaving budget for the next capture.
        if self.plan.jobs.len() * 2 > self.plan.tiles.len()
            && previous.is_some_and(|t| t.elapsed() < Duration::from_millis(60))
        {
            self.due = Some(Instant::now() + Duration::from_millis(35));
        } else if let Some(due) = pending {
            self.due = self.due.map(|next| next.min(due));
        }
        Ok(true)
    }

    pub(super) fn delay_ms(&self) -> u32 {
        self.due.map_or(30, |due| {
            due.saturating_duration_since(Instant::now())
                .as_millis()
                .min(29) as u32
        })
    }

    #[cfg(test)]
    pub(super) fn pending(&self) -> bool {
        self.due.is_some()
    }

    pub(super) fn refine(
        &mut self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        residual: &Texture,
    ) -> Result<bool> {
        let step = self.plan.next(self.scale);
        if step == 0 {
            self.due = None;
            return Ok(false);
        }
        let jobs = &self.plan.jobs;
        let detail_exit = step == self.plan.stages / 2 || step == self.plan.stages;
        let display = step <= 2 || detail_exit;
        // A new capture may preempt a display pass. Keep the union until
        // draw consumes it, including changes from earlier refinements.
        if display {
            for &[x, y, w, h] in jobs {
                let r = self.damage.get_or_insert([x, y, x, y]);
                r[0] = r[0].min(x);
                r[1] = r[1].min(y);
                r[2] = r[2].max(x + (w & 65535));
                r[3] = r[3].max(y + (h & 65535));
            }
        }
        let count = jobs.len() as u32;
        let (width, height) = jobs.iter().fold((0u32, 0u32), |(w, h), job| {
            (w.max(job[2] & 65535), h.max(job[3] & 65535))
        });
        let (groups_x, groups_y) = (width.div_ceil(16), height.div_ceil(8));
        let decode = self.decoder.as_ref().filter(|_| detail_exit).map(|d| &d[1]);
        // For 2x, stages 6 and 12 only decode. Stage 7 starts from block
        // output 4, bypassing both display-only stages. Keep every input
        // map available for neighbours which refine at a different rate.
        let index = (step - u32::from(self.scale == 2 && step > 6)) as usize;
        let src = &self.states[if self.scale == 2 && step == 7 {
            4
        } else {
            index - 1
        }];
        let dst = if decode.is_some() {
            None
        } else {
            self.states[index].uav.clone()
        };
        let encoded = &self.states[0];
        unsafe {
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            let work = self.buffers[1].as_ref().context("missing tile buffer")?;
            ctx.Map(work, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut map))?;
            std::ptr::copy_nonoverlapping(jobs.as_ptr(), map.pData.cast(), jobs.len());
            ctx.Unmap(work, 0);
            ctx.CSSetConstantBuffers(0, Some(&self.buffers));
            ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&input.srv)));
            if step == 1 {
                ctx.CSSetShader(&self.encode, None);
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&encoded.uav), None);
                ctx.Dispatch(groups_x, groups_y, count);
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
            }
            let first = (step == 1).then_some(&self.first);
            ctx.CSSetShader(first.or(decode).unwrap_or(&self.advance), None);
            let injection = if self.scale == 3 {
                encoded.srv.clone()
            } else if step == 7 {
                self.states[1].srv.clone()
            } else {
                None
            };
            ctx.CSSetShaderResources(1, Some(&[src.srv.clone(), injection]));
            let outputs = [dst, residual.uav.clone()];
            ctx.CSSetUnorderedAccessViews(0, 2, Some(outputs.as_ptr()), None);
            ctx.Dispatch(groups_x, groups_y, count);
            if let Some(decoder) = self.decoder.as_ref().filter(|_| step <= 2) {
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
                ctx.CSSetShaderResources(1, Some(std::slice::from_ref(&self.states[index].srv)));
                ctx.CSSetShader(&decoder[index - 1], None);
                ctx.Dispatch(groups_x, groups_y, count);
            }
            ctx.CSSetUnorderedAccessViews(0, 2, Some([None, None].as_ptr()), None);
            ctx.CSSetShaderResources(0, Some(&[None, None, None]));
        }
        // Keep the first detailed image if the previous stages already
        // consumed most of the time budget.
        let late = self.changed.is_some_and(|t| {
            t.elapsed() >= Duration::from_millis(if self.scale == 3 { 60 } else { 65 })
        });
        self.due = self
            .plan
            .pending(step, late)
            .then(|| Instant::now() + Duration::from_millis(if self.scale == 2 { 4 } else { 7 }));
        Ok(display)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_encoders_reject_uniform_input_and_heads_fit_the_shader() {
        let values: Vec<_> = WEIGHTS
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(values.len(), 2 * 432 + 9 * 16 * 16 + 4 * (4 + 9) * 16 * 4);
        assert!(values.iter().all(|w| w.is_finite()));
        for encoder in values[..864].chunks_exact(432) {
            for c in 0..48 {
                assert!((0..9).map(|k| encoder[k * 48 + c]).sum::<f32>().abs() < 1e-5);
            }
        }
        let two: Vec<_> = DOUBLE
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(two.len(), 432 + 6 * 2304 + 4 * 2052);
        for head in two[DOUBLE_BODY / 4..].chunks_exact(2052) {
            for c in 0..36 {
                assert!((0..9).map(|k| head[1728 + k * 36 + c]).sum::<f32>().abs() < 1e-5);
            }
        }
        assert!(two.iter().all(|w| w.is_finite()));
        for c in 0..48 {
            assert!((0..9).map(|k| two[k * 48 + c]).sum::<f32>().abs() < 1e-5);
        }
        assert!(two[432 + 4 * 2304..432 + 5 * 2304]
            .iter()
            .any(|w| w.abs() > 1e-4));
    }

    #[test]
    fn large_double_windows_keep_the_first_detailed_exit_even_after_a_cut() {
        assert_eq!(Plan::new(1920, 1080, 2).max_depth, DOUBLE_STAGES);
        let mut plan = Plan::new(1920, 1200, 2);
        assert!(texture_bytes(1920, 1200, 6, 2) <= MAX_TEXTURE_BYTES);
        for _ in 0..2 {
            plan.invalidate([0, 0, 1920, 1200]);
            plan.begin_frame();
            for stage in 1..=6 {
                assert_eq!(plan.next(2), stage);
                assert_eq!(plan.pending(stage, false), stage < 6);
            }
            assert_eq!(plan.next(2), 0);
        }
    }

    #[test]
    fn double_includes_the_spatial_decoder_in_the_halo_and_cutoff() {
        let mut plan = Plan::new(192, 128, 2);
        plan.invalidate([0, 0, 192, 128]);
        for stage in 1..=6 {
            assert_eq!(plan.next(2), stage);
            assert_eq!(plan.pending(stage, true), stage < 6);
        }
        plan.invalidate([53, 53, 54, 54]);
        plan.begin_frame();
        assert_eq!(plan.next(2), 1);
        assert_eq!(plan.jobs.len(), 4);
        assert_eq!(plan.jobs[0], [42, 42, 22 | 2 << 16, 22 | 1 << 16]);
        for stage in 2..=6 {
            assert_eq!(plan.next(2), stage);
        }
        assert_eq!(plan.next(2), 0);
    }

    #[test]
    fn tile_history_handles_crossing_edits_and_new_input_during_refinement() {
        let mut plan = Plan::new(144, 96, 3);
        plan.invalidate([0, 0, 144, 96]);
        for i in 1..=STEPS {
            assert_eq!(plan.next(3), i);
        }
        assert_eq!(plan.next(3), 0);
        plan.invalidate([63, 63, 65, 65]);
        assert_eq!(plan.next(3), 1);
        assert_eq!(plan.jobs.len(), 4);
        assert_eq!(plan.jobs[0], [54, 54, 10 | 3 << 16, 10 | 1 << 16]);
        assert_eq!(plan.next(3), 2);
        plan.invalidate([143, 95, 144, 96]);
        assert_eq!(plan.next(3), 1);
        assert_eq!(plan.jobs, vec![[134, 86, 10 | 3 << 16, 10 | 1 << 16]]);
        for _ in 0..24 {
            if plan.next(3) == 0 {
                break;
            }
        }
        assert!(plan.tiles.iter().all(|t| t.depth == STEPS));
    }

    #[test]
    fn late_background_stays_frozen_across_local_edits_until_a_full_reset() {
        let mut plan = Plan::new(192, 128, 3);
        plan.invalidate([0, 0, 192, 128]);
        for step in 1..=4 {
            assert_eq!(plan.next(3), step);
            assert_eq!(plan.pending(step, true), step != 4);
        }
        plan.invalidate([30, 30, 31, 31]);
        plan.begin_frame();
        for step in 1..=4 {
            assert_eq!(plan.next(3), step);
            assert_eq!(plan.jobs.len(), 1);
            assert_eq!(plan.jobs[0][2] & 65535, 19);
            assert_eq!(plan.pending(step, false), step != 4);
        }
        assert_eq!(plan.next(3), 0);
        plan.invalidate([1, 1, 191, 127]);
        plan.begin_frame();
        for step in 1..=STEPS {
            assert_eq!(plan.next(3), step);
        }
    }

    #[test]
    fn blinking_tile_does_not_block_static_background_or_read_unfinished_neighbours() {
        let mut plan = Plan::new(1280, 720, 3);
        plan.invalidate([0, 0, 1280, 720]);
        assert_eq!(plan.next(3), 1);
        for _ in 0..48 {
            plan.invalidate([30, 30, 31, 31]);
            assert_eq!(plan.next(3), 1);
            plan.next(3);
            assert!(plan.tiles[1].depth <= plan.tiles[0].depth + 1);
        }
        assert_eq!(plan.tiles.last().unwrap().depth, STEPS);
    }
}
