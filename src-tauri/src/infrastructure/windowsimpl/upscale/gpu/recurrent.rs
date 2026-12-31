use super::*;

mod budget;
#[cfg(feature = "local-upscale")]
mod local;
mod tensor;
use budget::{Budget, Timer};

const WEIGHTS: &[u8; 25_984] = include_bytes!("../loop.bin");
// RGB encoder and linear anchor, then five kernels with per-channel shifts.
const DOUBLE_START: usize = (432 + 2304) * 4;
const DOUBLE_LAYER: usize = (2304 + 16) * 4;
const DOUBLE_BODY: usize = DOUBLE_START + 5 * DOUBLE_LAYER;
// Four luma phases per feature, followed by the full 3x3 RGB skip.
const DOUBLE_HEAD: usize = 9 * 16 * 4;
const DOUBLE: &[u8; DOUBLE_BODY + (DOUBLE_HEAD + 324) * 4] = include_bytes!("../detail.bin");
const TILE: u32 = 64;
// latest.hlsl maps intermediate feature rows modulo this height.
const ROWS: u32 = 512;
const BAND: u32 = ROWS - 32;
const HYBRID: &[u8; 25_296] = include_bytes!("../hybrid12.bin");
const DIRECTION: &[u8; 18_384] = include_bytes!("../direction.bin");
const MEDIUM: &[u8; 40_208] = include_bytes!("../preview16.bin");
type Rect = [u32; 4];

#[derive(Default)]
struct Batch {
    jobs: Vec<Rect>,
    groups: [u32; 3],
}

impl Batch {
    fn clip_rows(&mut self, source: &Self, top: u32, end: u32) {
        self.jobs.clear();
        let (mut width, mut height) = (0, 0);
        for &[x, y, w, h] in &source.jobs {
            let a = top.max(y);
            let b = end.min(y + (h & 65535));
            if a < b {
                self.jobs.push([x, a, w, (h & 0xffff0000) | (b - a)]);
                width = width.max(w & 65535);
                height = height.max(b - a);
            }
        }
        self.groups = [
            width.div_ceil(16),
            height.div_ceil(8),
            self.jobs.len() as u32,
        ];
    }

    fn pack(&mut self, rects: &mut [Rect], scale: u32, exit: u32) {
        self.jobs.clear();
        let (mut w, mut h) = (0, 0);
        for rect in rects {
            let [x, y, r, b] = std::mem::take(rect);
            if r == 0 {
                continue;
            }
            w = w.max(r - x);
            h = h.max(b - y);
            self.jobs
                .push([x, y, (r - x) | scale << 16, (b - y) | exit << 16]);
        }
        self.groups = [w.div_ceil(16), h.div_ceil(8), self.jobs.len() as u32];
    }
}

// Two disjoint lists of tiles. The last layer only writes pixels whose
// receptive field touches an edit. Scratch needs one more halo so no
// retained value from an earlier frame can influence those pixels.
struct Plan {
    width: u32,
    height: u32,
    cols: u32,
    rows: u32,
    edits: Vec<Rect>,
    regions: Vec<Rect>,
    work: Batch,
    output: Batch,
}

impl Plan {
    fn new(width: u32, height: u32) -> Self {
        let (cols, rows) = (width.div_ceil(TILE), height.div_ceil(TILE));
        let count = (cols * rows) as usize;
        Self {
            width,
            height,
            cols,
            rows,
            edits: Vec::with_capacity(count),
            regions: vec![[0; 4]; count],
            work: Batch::default(),
            output: Batch::default(),
        }
    }

    fn full(&self) -> Rect {
        [0, 0, self.width, self.height]
    }

    fn expand(&self, [x, y, r, b]: Rect, n: u32) -> Rect {
        [
            x.saturating_sub(n),
            y.saturating_sub(n),
            (r + n).min(self.width),
            (b + n).min(self.height),
        ]
    }

    fn add(&mut self, [x, y, r, b]: Rect) {
        for row in y / TILE..b.div_ceil(TILE) {
            for col in x / TILE..r.div_ceil(TILE) {
                let a = &mut self.regions[(row * self.cols + col) as usize];
                let left = x.max(col * TILE);
                let top = y.max(row * TILE);
                a[0] = if a[2] == 0 { left } else { left.min(a[0]) };
                a[1] = if a[2] == 0 { top } else { top.min(a[1]) };
                a[2] = a[2].max(r.min((col + 1) * TILE));
                a[3] = a[3].max(b.min((row + 1) * TILE));
            }
        }
    }

    fn first_batch(&self) -> &Batch {
        if self.work.jobs.is_empty() {
            &self.output
        } else {
            &self.work
        }
    }

    fn coverage(&self) -> f32 {
        let pixels: u32 = self
            .first_batch()
            .jobs
            .iter()
            .map(|r| (r[2] & 65535) * (r[3] & 65535))
            .sum();
        pixels as f32 / (self.width * self.height) as f32
    }

    fn for_program(&mut self, scale: u32, program: &Program) {
        // A pixel loop reads the input directly. Both two-pass models
        // read just a 3x3 patch of the intermediate features.
        let halo = match program.passes.len() {
            1 => 0,
            2 => 1,
            _ => program.radius,
        };
        self.build(scale, program.radius, program.exit, halo);
    }

    fn build(&mut self, scale: u32, radius: u32, exit: u32, halo: u32) {
        self.work.jobs.clear();
        // A cut needs neither a per-tile halo nor a repeated upload of the
        // same 64x64 grid.
        if self.edits.as_slice() == [self.full()] {
            if halo != 0 {
                self.work.pack(&mut [self.full()], scale, 0);
            }
            self.output.pack(&mut [self.full()], scale, exit);
            return;
        }
        for i in 0..self.edits.len() {
            self.add(self.expand(self.edits[i], radius));
        }
        self.output.pack(&mut self.regions, scale, exit);
        if halo == 0 {
            return;
        }
        for i in 0..self.output.jobs.len() {
            let [x, y, w, h] = self.output.jobs[i];
            self.add(self.expand([x, y, x + (w & 65535), y + (h & 65535)], halo));
        }
        self.work.pack(&mut self.regions, scale, 0);
    }
}

fn constants(device: &ID3D11Device, bytes: &[u8]) -> Result<Option<ID3D11Buffer>> {
    ensure!(bytes.len() % 16 == 0 && bytes.len() <= 65536);
    let desc = D3D11_BUFFER_DESC {
        ByteWidth: bytes.len() as u32,
        Usage: D3D11_USAGE_IMMUTABLE,
        BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
        ..Default::default()
    };
    let data = D3D11_SUBRESOURCE_DATA {
        pSysMem: bytes.as_ptr().cast(),
        ..Default::default()
    };
    let mut buffer = None;
    unsafe { device.CreateBuffer(&desc, Some(&data), Some(&mut buffer))? };
    Ok(buffer)
}

fn shader(device: &ID3D11Device, code: &[u8]) -> Result<ID3D11ComputeShader> {
    let mut value = None;
    unsafe { device.CreateComputeShader(code, None, Some(&mut value))? };
    value.context("missing recurrent compute shader")
}

struct Pass {
    layer: Layer,
    source: Option<usize>,
    injection: bool,
    target: Option<usize>,
}

struct Program {
    exit: u32,
    radius: u32,
    passes: Vec<Pass>,
}

#[derive(Clone, Copy, PartialEq)]
enum Preview {
    Directional,
    Hybrid,
    Medium,
}

impl Program {
    fn latest(device: &ID3D11Device, depth: usize, mut data: &[u8]) -> Result<Self> {
        let mut passes = Vec::with_capacity(depth + 1);
        let body = shader(device, shader!("latest-BODY"))?;
        for i in 0..=depth {
            let (code, count) = if i == 0 {
                (shader(device, shader!("latest-FIRST"))?, 224)
            } else if i == depth - 1 {
                (shader(device, shader!("latest-DECODE"))?, 867)
            } else if i == depth {
                (shader(device, shader!("latest-FINISH"))?, 667)
            } else {
                (body.clone(), 2312)
            };
            let (params, tail) = data
                .split_at_checked(count * 16)
                .context("incomplete CNN parameters")?;
            data = tail;
            passes.push(Pass {
                layer: Layer {
                    shader: code,
                    constants: constants(device, params)?,
                },
                source: (i > 0).then_some(1 - i % 2),
                target: (i < depth).then_some(i % 2),
                injection: false,
            });
        }
        ensure!(data.is_empty(), "unexpected trailing CNN parameters");
        Ok(Self {
            radius: depth as u32 + 1,
            exit: 1,
            passes,
        })
    }

    fn preview(device: &ID3D11Device, model: Preview) -> Result<Self> {
        let (mut data, width, depth, code): (&[u8], usize, usize, _) = match model {
            Preview::Directional => (
                DIRECTION,
                12,
                5,
                [
                    shader!("begin12"),
                    shader!("direction"),
                    shader!("finish12"),
                ],
            ),
            Preview::Hybrid => (
                HYBRID,
                12,
                5,
                [shader!("begin12"), shader!("core12"), shader!("finish12")],
            ),
            Preview::Medium => (
                MEDIUM,
                16,
                5,
                [shader!("begin16"), shader!("core16"), shader!("finish16")],
            ),
        };
        let first = width * if width == 16 { 10 } else { 26 };
        let inputs = if model == Preview::Directional {
            12 + 4 * 8 + 4 * 4 // Centre, axes, diagonals.
        } else {
            width * 9
        };
        let stride = width * (inputs + 1);
        let body = shader(device, code[1])?;
        let mut passes = Vec::new();
        for i in 0..=depth {
            let (count, shader) = if i == 0 {
                (first, shader(device, code[0])?)
            } else if i == depth {
                (36 * (width + 1), shader(device, code[2])?)
            } else if width == 12 && i == 2 {
                // Keep the full 3x3 input to the shared update in both 12-channel models.
                (
                    width * (9 * width + 1) + 2 * width * (width + 1),
                    shader(device, shader!("feedback12"))?,
                )
            } else {
                (stride, body.clone())
            };
            let (bytes, rest) = data.split_at(count * 4);
            data = rest;
            passes.push(Pass {
                layer: Layer {
                    shader,
                    constants: constants(device, bytes)?,
                },
                source: (i > 0).then_some((i + 1) % 2),
                injection: false,
                target: (i < depth).then_some(i % 2),
            });
        }
        ensure!(data.is_empty());
        Ok(Self {
            exit: 1,
            radius: if width == 12 { 7 } else { 6 },
            passes,
        })
    }

    // Specialized kernels need only the work rectangles at run time.
    fn compiled(device: &ID3D11Device, code: &[u8]) -> Result<Layer> {
        Ok(Layer {
            shader: shader(device, code)?,
            constants: None,
        })
    }

    fn pixel(device: &ID3D11Device, code: &[u8]) -> Result<Self> {
        Ok(Self {
            exit: 1,
            radius: 2,
            passes: vec![Pass {
                layer: Self::compiled(device, code)?,
                source: None,
                injection: false,
                target: None,
            }],
        })
    }

    fn fused(device: &ID3D11Device, first: &[u8], last: &[u8]) -> Result<Self> {
        Ok(Self {
            exit: 1,
            radius: 3,
            passes: vec![
                Pass {
                    layer: Self::compiled(device, first)?,
                    source: None,
                    injection: false,
                    target: Some(0),
                },
                Pass {
                    layer: Self::compiled(device, last)?,
                    source: Some(0),
                    injection: false,
                    target: None,
                },
            ],
        })
    }

    fn guide(device: &ID3D11Device) -> Result<Self> {
        Self::fused(device, shader!("project16"), shader!("guide8"))
    }

    fn double(device: &ID3D11Device) -> Result<Self> {
        // State 0 is the unactivated anchor. The two passes through the
        // shared block alternate temporary states 1 and 2.
        let mut passes = Vec::new();
        let mut add = |layer, source, target, injection| {
            passes.push(Pass {
                layer,
                source,
                target,
                injection,
            })
        };
        add(
            Layer {
                shader: shader(device, shader!("encode"))?,
                constants: constants(device, &DOUBLE[..432 * 4])?,
            },
            None,
            Some(1),
            false,
        );
        let make = |code: &[u8]| Self::compiled(device, code);
        add(make(shader!("first2"))?, Some(1), Some(0), false);
        let shared1 = make(shader!("update2-1"))?;
        let shared2 = make(shader!("update2-2"))?;
        add(make(shader!("second2"))?, Some(0), Some(1), false);
        add(shared1.clone(), Some(1), Some(2), false);
        add(shared2.clone(), Some(2), Some(1), false);
        add(make(shader!("update2-3"))?, Some(1), Some(2), true);
        add(make(shader!("update2-0"))?, Some(2), Some(1), false);
        add(shared1, Some(1), Some(2), false);
        add(shared2, Some(2), Some(1), false);
        add(make(shader!("update2-4"))?, Some(1), Some(2), false);
        add(make(shader!("decode2"))?, Some(2), None, false);
        Ok(Self {
            exit: 8,
            radius: 11,
            passes,
        })
    }

    fn triple(device: &ID3D11Device) -> Result<Vec<Self>> {
        let params = constants(device, WEIGHTS)?;
        let layer = |code| -> Result<Layer> {
            Ok(Layer {
                shader: shader(device, code)?,
                constants: params.clone(),
            })
        };
        let encode = layer(shader!("encode"))?;
        let first = layer(shader!("first"))?;
        let advance = layer(shader!("advance"))?;
        let mut result = Vec::new();
        for exit in [1, 2, 4, 8] {
            let mut passes = vec![Pass {
                layer: encode.clone(),
                source: None,
                injection: false,
                target: Some(0),
            }];
            for i in 0..exit as usize {
                passes.push(Pass {
                    layer: if i == 0 {
                        first.clone()
                    } else {
                        advance.clone()
                    },
                    source: Some(if i == 0 { 0 } else { 2 - i % 2 }),
                    target: Some(1 + i % 2),
                    injection: true,
                });
            }
            result.push(Self {
                exit,
                radius: exit + 1,
                passes,
            });
        }
        Ok(result)
    }
}

pub(super) struct Recurrent {
    tensor: Option<tensor::Tensor>,
    banded: bool,
    #[cfg(feature = "local-upscale")]
    local: Option<local::Model>,
    plan: Plan,
    scale: u32,
    previous: Texture,
    bounds: Texture,
    readback: ID3D11Texture2D,
    states: Vec<Texture>,
    work: Option<ID3D11Buffer>,
    compare: ID3D11ComputeShader,
    programs: Vec<Program>,
    budget: Budget,
    timer: Option<Timer>,
    damage: Option<Rect>,
}

impl Recurrent {
    pub(super) fn new(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        mode: RecurrentMode,
    ) -> Result<Self> {
        let scale = mode.scale();
        let plan = Plan::new(width, height);
        // The fixed guide needs only two FP16 float4s per input pixel.
        let (fps, state_count, slices) = match mode {
            #[cfg(test)]
            RecurrentMode::Legacy { fps, .. } => (Some(fps), 3, 4),
            RecurrentMode::Guide8 => (None, 1, 2),
            RecurrentMode::Latest { fps, tensor: false } => (Some(fps), 2, 8),
            RecurrentMode::Latest { fps, tensor: true } => {
                ensure!(
                    (width, height) == (1920, 1080),
                    "CUDA kernels require 1080p"
                );
                (Some(fps), 0, 0)
            }
            #[cfg(feature = "local-upscale")]
            RecurrentMode::Local { .. } => (None, 0, 0),
        };
        let latest = matches!(mode, RecurrentMode::Latest { .. });
        let state_height = if latest { height.min(ROWS) } else { height };
        let output_bytes = if latest { 4 } else { 8 };
        let bytes = width as u64
            * (u64::from(state_height) * state_count * slices as u64 * 8
                + u64::from(height) * (8 + output_bytes * u64::from(scale).pow(2)));
        let bytes = match mode {
            RecurrentMode::Latest { tensor: true, .. } => bytes + tensor::buffer_bytes(),
            #[cfg(feature = "local-upscale")]
            RecurrentMode::Local { baseline } => bytes + local::Model::buffer_bytes(baseline),
            _ => bytes,
        };
        ensure!(
            matches!(scale, 2 | 3) && plan.regions.len() <= 4096 && bytes <= 800 * 1024 * 1024,
            "recurrent state exceeds GPU budget"
        );
        let previous = Texture::new(device, width, height, DXGI_FORMAT_B8G8R8A8_UNORM, 1, false)?;
        let bounds = Texture::new(device, plan.cols, plan.rows, DXGI_FORMAT_R32_UINT, 1, true)?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        let mut readback = None;
        let mut work = None;
        unsafe {
            bounds.data.GetDesc(&mut desc);
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            device.CreateTexture2D(&desc, None, Some(&mut readback))?;
            let buffer = D3D11_BUFFER_DESC {
                ByteWidth: (plan.regions.len() * 16) as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                ..Default::default()
            };
            device.CreateBuffer(&buffer, None, Some(&mut work))?;
        }
        let states = (0..state_count)
            .map(|_| {
                Texture::new(
                    device,
                    width,
                    state_height,
                    DXGI_FORMAT_R16G16B16A16_FLOAT,
                    slices,
                    true,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let mut budget = Budget::new(fps.unwrap_or(60), width, height, scale);
        let mut cuda = None;
        let programs = if let RecurrentMode::Latest { fps, tensor } = mode {
            budget = Budget::latest(fps, width, height, tensor);
            if tensor {
                cuda = Some(tensor::Tensor::embedded(device)?);
                Vec::new()
            } else {
                vec![
                    Program::latest(device, 4, include_bytes!("../latest/spatial4.bin"))?,
                    Program::latest(device, 8, include_bytes!("../latest/spatial8.bin"))?,
                    Program::latest(device, 12, include_bytes!("../latest/spatial12.bin"))?,
                ]
            }
        } else if state_count == 0 {
            budget.forced = Some(1);
            vec![]
        } else if fps.is_none() {
            budget.forced = Some(1);
            vec![Program::guide(device)?]
        } else if scale == 2 {
            vec![
                Program::fused(device, shader!("compress"), shader!("bridge8"))?,
                Program::pixel(device, shader!("pixel12"))?,
                Program::guide(device)?,
                Program::pixel(device, shader!("pixel16"))?,
                Program::preview(device, Preview::Directional)?,
                Program::preview(device, Preview::Hybrid)?,
                Program::preview(device, Preview::Medium)?,
                Program::double(device)?,
            ]
        } else {
            Program::triple(device)?
        };
        Ok(Self {
            #[cfg(feature = "local-upscale")]
            local: match mode {
                RecurrentMode::Local { baseline } => {
                    Some(local::Model::new(device, width, height, baseline)?)
                }
                _ => None,
            },
            tensor: cuda,
            banded: latest && state_height < height,
            plan,
            scale,
            previous,
            bounds,
            states,
            work,
            programs,
            readback: readback.context("tile readback")?,
            compare: shader(device, shader!("compare"))?,
            budget,
            timer: fps.and_then(|_| Timer::new(device).ok()),
            damage: None,
        })
    }

    pub(super) fn take_damage(&mut self) -> Option<Rect> {
        self.damage.take()
    }

    pub(super) fn submitted(&mut self, cpu: f32) {
        self.budget.submitted(cpu);
    }

    #[cfg(test)]
    pub(super) fn force(&mut self, level: usize) {
        self.budget.forced = Some(level);
    }

    #[cfg(test)]
    pub(super) fn uses_cuda(&self) -> bool {
        self.tensor.is_some()
    }

    #[cfg(test)]
    pub(super) fn level(&self) -> usize {
        self.budget.current().unwrap_or(0)
    }

    #[cfg(test)]
    pub(super) fn full_update(&self) -> bool {
        if self.tensor.is_some() {
            return true;
        }
        #[cfg(feature = "local-upscale")]
        if self.local.is_some() {
            return true;
        }
        // Output rectangles are disjoint. A full bounding box alone can
        // also mean two tiny edits in opposite corners.
        let area: u32 = self
            .plan
            .output
            .jobs
            .iter()
            .map(|job| (job[2] & 65535) * (job[3] & 65535))
            .sum();
        area == self.plan.width * self.plan.height
    }

    fn upload(&self, ctx: &ID3D11DeviceContext, jobs: &[Rect]) -> Result<()> {
        unsafe {
            let work = self.work.as_ref().context("missing tile buffer")?;
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(work, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut map))?;
            std::ptr::copy_nonoverlapping(jobs.as_ptr(), map.pData.cast(), jobs.len());
            ctx.Unmap(work, 0);
            ctx.CSSetConstantBuffers(1, Some(std::slice::from_ref(&self.work)));
        }
        Ok(())
    }

    fn execute(
        &mut self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        residual: &Texture,
        level: usize,
    ) -> Result<()> {
        if let Some(tensor) = &mut self.tensor {
            return tensor.run(input, residual, level - 1);
        }
        let program = &self.programs[level - 1];
        if self.banded {
            // Clip disjoint jobs after planning so the entire output, including
            // partial edits crossing a band edge, is still submitted in one draw.
            let (mut work, mut output) = (Batch::default(), Batch::default());
            let halo = program.radius;
            debug_assert!(BAND + 2 * halo <= ROWS);
            for top in (0..self.plan.height).step_by(BAND as usize) {
                output.clip_rows(&self.plan.output, top, top + BAND);
                if output.jobs.is_empty() {
                    continue;
                }
                work.clip_rows(&self.plan.work, top.saturating_sub(halo), top + BAND + halo);
                self.dispatch(ctx, input, residual, program, &work, Some(&output))?;
            }
            return Ok(());
        }
        // The short 2x shaders only read positions and extents. On a
        // full cut the work and output jobs differ only in the exit bits.
        let same_rect = self.scale == 2
            && program.exit == 1
            && self.plan.edits.as_slice() == [self.plan.full()];
        self.dispatch(
            ctx,
            input,
            residual,
            program,
            self.plan.first_batch(),
            (program.passes.len() > 1 && !same_rect).then_some(&self.plan.output),
        )
    }

    fn dispatch<'a>(
        &self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        residual: &Texture,
        program: &Program,
        mut batch: &'a Batch,
        last_batch: Option<&'a Batch>,
    ) -> Result<()> {
        self.upload(ctx, &batch.jobs)?;
        unsafe {
            ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&input.srv)));
            for (i, pass) in program.passes.iter().enumerate() {
                let last = i + 1 == program.passes.len();
                if let Some(final_jobs) = last_batch.filter(|_| last) {
                    batch = final_jobs;
                    self.upload(ctx, &batch.jobs)?;
                }
                ctx.CSSetShader(&pass.layer.shader, None);
                ctx.CSSetConstantBuffers(0, Some(std::slice::from_ref(&pass.layer.constants)));
                let source = pass.source.and_then(|j| self.states[j].srv.clone());
                let anchor = if pass.injection {
                    self.states[0].srv.clone()
                } else {
                    None
                };
                ctx.CSSetShaderResources(1, Some(&[source, anchor]));
                let target = pass.target.and_then(|j| self.states[j].uav.clone());
                let output = if last { residual.uav.clone() } else { None };
                ctx.CSSetUnorderedAccessViews(0, 2, Some([target, output].as_ptr()), None);
                let [x, y, z] = batch.groups;
                ctx.Dispatch(x, y, z);
                ctx.CSSetUnorderedAccessViews(0, 2, Some([None, None].as_ptr()), None);
            }
            ctx.CSSetShaderResources(0, Some(&[None, None, None]));
        }
        Ok(())
    }

    // Warm the compact program before capture. Measure the actual input
    // dimensions once, then refine the estimate on dense frames.
    pub(super) fn prepare(
        &mut self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        residual: &Texture,
    ) -> Result<()> {
        if self.budget.forced.is_some() {
            return Ok(());
        }
        self.plan.edits.push(self.plan.full());
        if self.tensor.is_none() {
            self.plan.for_program(self.scale, &self.programs[0]);
        }
        let bounds = self.bounds.data.clone();
        let readback = self.readback.clone();
        let sync = || -> Result<()> {
            unsafe {
                ctx.CopyResource(&readback, &bounds);
                let mut map = D3D11_MAPPED_SUBRESOURCE::default();
                ctx.Map(&readback, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
                ctx.Unmap(&readback, 0);
            }
            Ok(())
        };
        self.execute(ctx, input, residual, 1)?;
        sync()?;
        let start = std::time::Instant::now();
        if let Some(timer) = &mut self.timer {
            timer.start(ctx, 1, 1.);
        }
        self.execute(ctx, input, residual, 1)?;
        if let Some(timer) = &self.timer {
            timer.end(ctx);
        }
        sync()?;
        // Seed the conservative wall time even if queries are unavailable
        // or disjoint. A valid GPU interval supersedes it.
        self.budget
            .record(1, start.elapsed().as_secs_f32() * 1000., true);
        if let Some(timer) = &mut self.timer {
            timer.read(ctx, &mut self.budget, true);
        }
        self.plan.edits.clear();
        Ok(())
    }

    fn changes(
        &mut self,
        ctx: &ID3D11DeviceContext,
        source: Option<ID3D11ShaderResourceView>,
        input: &Texture,
        origin: [u32; 2],
    ) -> Result<Option<[u32; 4]>> {
        self.upload(
            ctx,
            &[[origin[0], origin[1], self.plan.width, self.plan.height]],
        )?;
        let plan = &mut self.plan;
        let mut dirty = [plan.width, plan.height, 0, 0];
        unsafe {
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
            if let Some(timer) = &mut self.timer {
                timer.read(ctx, &mut self.budget, false);
            }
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
                plan.edits.push(plan.full());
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
                    plan.edits.push(rect);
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
        self.plan.edits.clear();
        if self.budget.current().is_none() {
            self.plan.edits.push(self.plan.full());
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
        #[cfg(feature = "local-upscale")]
        if let Some(model) = &mut self.local {
            // Reuse the exact input comparison above. A changed frame is always
            // reconstructed in full, independently of the previous frame.
            self.budget.choose(true, 1);
            model.run(ctx, input, residual)?;
            return Ok(true);
        }
        if let Some(tensor) = &mut self.tensor {
            // CUDA reconstructs a whole frame even on small edits. Allow a
            // downgrade under pressure, but wait for a dense edit to upgrade.
            let dense = self.plan.edits.as_slice() == [self.plan.full()]
                || self
                    .plan
                    .edits
                    .iter()
                    .map(|[x, y, r, b]| (r - x) * (b - y))
                    .sum::<u32>()
                    * 4
                    >= self.plan.width * self.plan.height * 3;
            let level = self.budget.choose_tensor(dense);
            if let Some(timer) = &mut self.timer {
                timer.start(ctx, level, 1.);
            }
            tensor.run(input, residual, level - 1)?;
            if let Some(timer) = &self.timer {
                timer.end(ctx);
            }
            return Ok(true);
        }
        let previous = self.budget.current();
        let build = |plan: &mut Plan, level: usize| {
            plan.for_program(self.scale, &self.programs[level - 1]);
        };
        // Measure the first dispatch, including any scratch halo. Fades and videos
        // can leave a static title bar or a few columns untouched.
        if let Some(old) = previous {
            build(&mut self.plan, old);
        }
        let dense = previous.is_none() || self.plan.coverage() >= 0.75;
        let level = self.budget.choose(dense, self.programs.len());
        if previous != Some(level) {
            self.plan.edits.clear();
            self.plan.edits.push(self.plan.full());
            build(&mut self.plan, level);
        }
        for &[x, y, w, h] in &self.plan.output.jobs {
            let r = self.damage.get_or_insert([x, y, x, y]);
            r[0] = r[0].min(x);
            r[1] = r[1].min(y);
            r[2] = r[2].max(x + (w & 65535));
            r[3] = r[3].max(y + (h & 65535));
        }
        if dense {
            if let Some(timer) = &mut self.timer {
                timer.start(ctx, level, self.plan.coverage());
            }
        }
        self.execute(ctx, input, residual, level)?;
        if dense {
            if let Some(timer) = &self.timer {
                timer.end(ctx);
            }
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BRIDGE: &[u8; 4_400] = include_bytes!("../bridge8.bin");
    const PIXEL12: &[u8; 5_904] = include_bytes!("../pixel12.bin");
    const PIXEL16: &[u8; 8_848] = include_bytes!("../pixel16.bin");
    const GUIDE: &[u8; 6_736] = include_bytes!("../guide8.bin");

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
        assert_eq!(two.len(), 432 + 6 * 2304 + 5 * 16 + DOUBLE_HEAD + 324);
        let head = &two[DOUBLE_BODY / 4..];
        for c in 0..36 {
            let sum = (0..9).map(|k| head[DOUBLE_HEAD + k * 36 + c]).sum::<f32>();
            assert!(sum.abs() < 1e-5);
        }
        assert!(two.iter().all(|w| w.is_finite()));
        for c in 0..48 {
            assert!((0..9).map(|k| two[k * 48 + c]).sum::<f32>().abs() < 1e-5);
        }
        let feedback = (DOUBLE_START + 3 * DOUBLE_LAYER) / 4;
        assert!(two[feedback..feedback + 2304]
            .iter()
            .any(|w| w.abs() > 1e-4));
        for layer in two[DOUBLE_START / 4..DOUBLE_BODY / 4].chunks_exact(2320) {
            assert!(layer[2304..].iter().any(|b| b.abs() > 1e-4));
        }
    }

    #[test]
    fn two_by_two_decoders_preserve_the_input_mean_before_packing() {
        // Average the four bilinear samples along one axis. The skip must
        // cancel the blur on matching colors and never mix mean colors.
        let blur = [0.125, 0.75, 0.125];
        for (weights, inputs, colors, guided) in [
            (BRIDGE.as_slice(), 8, 1, false),
            (PIXEL12.as_slice(), 12, 1, false),
            (GUIDE.as_slice(), 8, 1, true),
            (PIXEL16.as_slice(), 16, 1, false),
            (DIRECTION.as_slice(), 9 * 12, 1, false),
            (HYBRID.as_slice(), 9 * 12, 1, false),
            (MEDIUM.as_slice(), 9 * 16, 1, false),
            (DOUBLE.as_slice(), 9 * 16, 3, false),
        ] {
            let means: Vec<f32> = weights
                .chunks_exact(16)
                .map(|phases| {
                    phases
                        .chunks_exact(4)
                        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                        .sum::<f32>()
                        / 4.
                })
                .collect();
            let (mut body, skip) = means.split_at(means.len() - 9 * colors * colors);
            for (i, &mean) in skip.iter().enumerate() {
                let k = i / (colors * colors);
                let mut expected = 0.;
                if i / colors % colors == i % colors {
                    expected = if k == 4 { 1. } else { 0. };
                    expected -= blur[k / 3] * blur[k % 3];
                }
                assert!((mean - expected).abs() < 1e-6);
            }
            if guided {
                assert!(body[body.len() - 4..].iter().all(|v| v.abs() < 1e-6));
                body = &body[..body.len() - (5 * 8 + 2 * 8 + 4)];
            }
            // One shared gain per 2x2 block keeps these four phases zero-mean.
            assert!(body[body.len() - inputs..].iter().all(|v| v.abs() < 1e-6));
        }
    }

    #[test]
    fn channel_loops_reject_flat_color_in_both_branches() {
        for (weights, width) in [
            (BRIDGE.as_slice(), 16),
            (PIXEL12.as_slice(), 24),
            (PIXEL16.as_slice(), 32),
            (GUIDE.as_slice(), 16),
            (DIRECTION.as_slice(), 12),
            (HYBRID.as_slice(), 12),
        ] {
            let v: Vec<_> = weights
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                .collect();
            assert!(v.iter().all(|w| w.is_finite()));
            for c in 0..width {
                assert!((0..25).map(|k| v[width * k + c]).sum::<f32>().abs() < 1e-5);
            }
            for c in 0..4 {
                assert!(
                    (0..9)
                        .map(|k| v[v.len() - 36 + 4 * k + c])
                        .sum::<f32>()
                        .abs()
                        < 1e-5
                );
            }
        }
    }

    #[test]
    fn a_cut_is_one_full_dispatch_including_the_short_bottom_row() {
        let mut plan = Plan::new(1920, 1080);
        plan.edits.push(plan.full());
        plan.build(2, 7, 1, 7);
        assert_eq!(plan.work.groups, [120, 135, 1]);
        assert_eq!(plan.output.groups, plan.work.groups);
        assert_eq!(plan.output.jobs, [[0, 0, 1920 | 2 << 16, 1080 | 1 << 16]]);
        plan.edits.clear();
        plan.edits.push([101, 81, 102, 82]);
        plan.build(2, 7, 1, 7);
        assert_eq!(plan.output.jobs, [[94, 74, 15 | 2 << 16, 15 | 1 << 16]]);
    }

    #[test]
    fn a_static_border_does_not_hide_a_dense_frame() {
        let mut plan = Plan::new(1920, 1080);
        plan.edits.push([3, 1, 1918, 1079]);
        plan.build(2, 11, 8, 11);
        assert_eq!(plan.coverage(), 1.);
        plan.edits.clear();
        plan.edits.push([50, 50, 70, 70]);
        plan.build(2, 11, 8, 11);
        assert!(plan.coverage() < 0.01);
    }

    #[test]
    fn a_single_pass_counts_only_the_pixels_it_dispatches() {
        let mut plan = Plan::new(128, 64);
        plan.edits.extend([[10, 0, 52, 64], [74, 0, 116, 64]]);
        plan.build(2, 2, 1, 2);
        assert_eq!(plan.coverage(), 50. / 64.);
        // Reuse the plan with no scratch. The same edits now fall below
        // the 75% threshold and must not trigger a quality change.
        plan.build(2, 2, 1, 0);
        assert!(plan.work.jobs.is_empty());
        assert_eq!(plan.coverage(), 46. / 64.);
        assert_eq!(plan.first_batch().groups, [3, 8, 2]);
        plan.edits.clear();
        plan.edits.push(plan.full());
        plan.build(2, 2, 1, 0);
        assert_eq!(plan.coverage(), 1.);
        assert!(plan.work.jobs.is_empty());
    }

    #[test]
    fn merged_output_jobs_keep_their_input_halo() {
        let mut plan = Plan::new(192, 128);
        plan.edits
            .extend([[63, 63, 65, 65], [110, 90, 112, 92], [191, 127, 192, 128]]);
        plan.build(2, 11, 8, 11);
        assert_eq!(plan.output.jobs[0], [52, 52, 12 | 2 << 16, 12 | 8 << 16]);
        assert_eq!(plan.work.jobs[0], [41, 41, 23 | 2 << 16, 23]);
        assert!(plan.work.jobs.iter().all(|r| r[3] >> 16 == 0));
        plan.edits.clear();
        plan.edits.push([191, 127, 192, 128]);
        plan.build(3, 2, 1, 2);
        assert_eq!(plan.output.jobs, [[189, 125, 3 | 3 << 16, 3 | 1 << 16]]);
        assert_eq!(plan.work.jobs, [[187, 123, 5 | 3 << 16, 5]]);
    }
}
