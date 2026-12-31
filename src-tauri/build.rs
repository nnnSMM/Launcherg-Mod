use windows::{
    core::{s, PCSTR},
    Win32::Graphics::Direct3D::{
        Fxc::{D3DCompile, D3DCOMPILE_OPTIMIZATION_LEVEL3},
        ID3DBlob,
    },
};

fn compile_shader(name: &str, source: &str, entry: PCSTR, target: PCSTR) {
    fn bytes(blob: &ID3DBlob) -> &[u8] {
        unsafe { std::slice::from_raw_parts(blob.GetBufferPointer().cast(), blob.GetBufferSize()) }
    }
    let (mut code, mut errors) = (None, None);
    let result = unsafe {
        D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            None,
            None,
            None,
            entry,
            target,
            D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0,
            &mut code,
            Some(&mut errors),
        )
    };
    if let Err(e) = result {
        let detail = errors.as_ref().map(|b| String::from_utf8_lossy(bytes(b)));
        panic!("compiling {name}: {e} {detail:?}");
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join(name), bytes(&code.unwrap())).unwrap();
}

// Compile the trained weights into the instruction stream. Every coefficient
// index in these shaders becomes constant after unrolling.
fn coefficients(name: &str, bytes: &[u8]) -> String {
    use std::fmt::Write;
    assert_eq!(bytes.len() % 16, 0);
    let mut source = format!("static const float4 {name}[{}] = {{\n", bytes.len() / 16);
    for row in bytes.chunks_exact(16) {
        source.push_str("float4(");
        for (i, value) in row.chunks_exact(4).enumerate() {
            let v = f32::from_le_bytes(value.try_into().unwrap());
            assert!(v.is_finite());
            if i > 0 {
                source.push(',');
            }
            write!(source, "{v:.9e}f").unwrap();
        }
        source.push_str("),\n");
    }
    source.push_str("};\n");
    source
}

fn compile_pixel_loops() {
    let dir = "src/infrastructure/windowsimpl/upscale";
    let source = concat!(
        include_str!("src/infrastructure/windowsimpl/upscale/color.hlsl"),
        include_str!("src/infrastructure/windowsimpl/upscale/pixel.hlsl")
    );
    println!("cargo:rerun-if-changed={dir}/pixel.hlsl");
    for (name, width, count) in [
        ("bridge8", 8, 1100),
        ("pixel12", 12, 1476),
        ("pixel16", 16, 2212),
    ] {
        let file = format!("{dir}/{name}.bin");
        println!("cargo:rerun-if-changed={file}");
        let data = std::fs::read(file).unwrap();
        assert_eq!(data.len(), count * 4);
        let constants = coefficients("weights", &data);
        let shared = if name == "bridge8" {
            "#define BRIDGE\n"
        } else {
            ""
        };
        let shader = format!("#define WIDTH {width}\n{shared}{constants}{source}");
        if name == "bridge8" {
            compile_shader("compress.cso", &shader, s!("compress"), s!("cs_5_0"));
        }
        compile_shader(&format!("{name}.cso"), &shader, s!("resolve"), s!("cs_5_0"));
    }
}

// The anchor and five 3x3 kernels are shared across eleven dispatches.
// Specialize the two activation variants of the first recurrent kernel.
fn compile_detail() {
    let file = "src/infrastructure/windowsimpl/upscale/detail.bin";
    println!("cargo:rerun-if-changed={file}");
    let data = std::fs::read(file).unwrap();
    let source = concat!(
        include_str!("src/infrastructure/windowsimpl/upscale/color.hlsl"),
        include_str!("src/infrastructure/windowsimpl/upscale/loop2.hlsl")
    );
    const KERNEL: usize = 2304 * 4;
    const LAYER: usize = KERNEL + 16 * 4;
    let (anchor, body) = data[432 * 4..].split_at(KERNEL);
    let (layers, head) = body.split_at(5 * LAYER);
    assert_eq!(head.len(), (9 * 16 * 4 + 324) * 4);
    let anchor = coefficients("kernel", anchor);
    compile_shader(
        "first2.cso",
        &format!("#define FIRST\n{anchor}{source}"),
        s!("update2"),
        s!("cs_5_0"),
    );
    for (i, layer) in layers.chunks_exact(LAYER).enumerate() {
        let (w, b) = layer.split_at(KERNEL);
        let kernel = coefficients("kernel", w) + &coefficients("shift", b);
        let feedback = if i == 3 { "#define FEEDBACK\n" } else { "" };
        compile_shader(
            &format!("update2-{i}.cso"),
            &format!("{feedback}{kernel}{source}"),
            s!("update2"),
            s!("cs_5_0"),
        );
        if i == 0 {
            compile_shader(
                "second2.cso",
                &format!("#define SECOND\n{kernel}{source}"),
                s!("update2"),
                s!("cs_5_0"),
            );
        }
    }
    let head = coefficients("kernel", head);
    compile_shader(
        "decode2.cso",
        &format!("#define DECODE\n{head}{source}"),
        s!("decode2"),
        s!("cs_5_0"),
    );
}

fn main() {
    // Keep shader compilation out of the hotkey-to-first-frame path.
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/filter.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/present.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/loop.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/loop2.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/preview.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/color.hlsl");
    let filter = include_str!("src/infrastructure/windowsimpl/upscale/filter.hlsl");
    for n in [8, 16] {
        for (inputs, outputs) in [(1, n), (n, n), (n, 4)] {
            let source = format!("#define INPUTS {inputs}\n#define OUTPUTS {outputs}\n{filter}");
            compile_shader(
                &format!("filter-{inputs}-{outputs}.cso"),
                &source,
                s!("filterPixel"),
                s!("cs_5_0"),
            );
        }
    }
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/latest.hlsl");
    let latest = include_str!("src/infrastructure/windowsimpl/upscale/latest.hlsl");
    for (stage, count, outputs) in [
        ("FIRST", 224, 8),
        ("BODY", 2312, 8),
        ("DECODE", 867, 3),
        ("FINISH", 667, 3),
    ] {
        compile_shader(
            &format!("latest-{stage}.cso"),
            &format!("#define {stage}\n#define COUNT {count}\n#define OUTS {outputs}\n{latest}"),
            s!("main"),
            s!("cs_5_0"),
        );
    }
    let present = include_str!("src/infrastructure/windowsimpl/upscale/present.hlsl");
    compile_shader("fullscreen.cso", present, s!("fullscreen"), s!("vs_5_0"));
    compile_shader("display.cso", present, s!("display"), s!("ps_5_0"));
    compile_shader("packed.cso", present, s!("displayPacked"), s!("ps_5_0"));
    compile_shader("local-rgb.cso", present, s!("displayRgb"), s!("ps_5_0"));
    let recurrent = include_str!("src/infrastructure/windowsimpl/upscale/loop.hlsl");
    compile_shader(
        "compare.cso",
        &format!("#define COMPARE\n{recurrent}"),
        s!("compare"),
        s!("cs_5_0"),
    );
    compile_shader("encode.cso", recurrent, s!("encode"), s!("cs_5_0"));
    compile_shader("advance.cso", recurrent, s!("advance"), s!("cs_5_0"));
    compile_shader(
        "first.cso",
        &format!("#define FIRST\n{recurrent}"),
        s!("advance"),
        s!("cs_5_0"),
    );
    compile_detail();
    compile_pixel_loops();
    let preview = concat!(
        include_str!("src/infrastructure/windowsimpl/upscale/color.hlsl"),
        include_str!("src/infrastructure/windowsimpl/upscale/preview.hlsl")
    );
    for (n, size) in [(12, 5), (16, 3)] {
        let begin = format!("#define WIDTH {n}\n#define SIZE {size}\n#define BEGIN\n{preview}");
        let body = format!("#define WIDTH {n}\n#define SIZE 3\n{preview}");
        compile_shader(
            &format!("begin{n}.cso"),
            &begin,
            s!("feature"),
            s!("cs_5_0"),
        );
        compile_shader(&format!("core{n}.cso"), &body, s!("feature"), s!("cs_5_0"));
        compile_shader(&format!("finish{n}.cso"), &body, s!("finish"), s!("cs_5_0"));
    }
    let guide = "src/infrastructure/windowsimpl/upscale/guide8.bin";
    println!("cargo:rerun-if-changed={guide}");
    let data = std::fs::read(guide).unwrap();
    let (begin, end) = data.split_at((16 * 26 + 16 * 8 + 8 + 16 + 8) * 4);
    let first = coefficients("weights", begin);
    let last = coefficients("weights", end);
    compile_shader(
        "project16.cso",
        &format!(
            "#define PROJECT\n#define BEGIN\n#define WIDTH 16\n#define SIZE 5\n{first}{preview}"
        ),
        s!("feature"),
        s!("cs_5_0"),
    );
    compile_shader(
        "guide8.cso",
        &format!("#define GUIDE\n#define PROJECT\n#define FUSED\n#define WIDTH 8\n#define SIZE 3\n{last}{preview}"),
        s!("finish"),
        s!("cs_5_0"),
    );
    compile_shader(
        "feedback12.cso",
        &format!("#define FEEDBACK\n#define WIDTH 12\n#define SIZE 3\n{preview}"),
        s!("feature"),
        s!("cs_5_0"),
    );
    compile_shader(
        "direction.cso",
        &format!("#define DIRECTIONAL\n#define WIDTH 12\n#define SIZE 3\n{preview}"),
        s!("feature"),
        s!("cs_5_0"),
    );
    tauri_build::build()
}
