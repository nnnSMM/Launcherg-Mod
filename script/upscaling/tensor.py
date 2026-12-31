"""Build a private SM 8.9 companion to the Launcherg D3D11 shader pack."""
import argparse
import ctypes as ct
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import torch

from artflow import read_layers
from refine import reference, weights

DEFAULT = Path(__file__).with_name("refine12.npz")


def compile_cuda(source, library):
    """Compile with the local CUDA 12 NVRTC and its matching builtins DLL."""
    def check(code):
        if code:
            raise RuntimeError(f"NVRTC failed ({code})")

    with os.add_dll_directory(str(library.parent)):
        lib = ct.WinDLL(str(library))
        program = ct.c_void_p()
        check(lib.nvrtcCreateProgram(ct.byref(program), source.encode(), b"loop.cu", 0, None, None))
        try:
            flags = [b"--gpu-architecture=sm_89", b"--std=c++17", b"--use_fast_math"]
            args = (ct.c_char_p*len(flags))(*flags)
            result = lib.nvrtcCompileProgram(program, len(flags), args)
            length = ct.c_size_t()
            if result:
                check(lib.nvrtcGetProgramLogSize(program, ct.byref(length)))
                log = ct.create_string_buffer(length.value)
                check(lib.nvrtcGetProgramLog(program, log))
                raise RuntimeError(log.value.decode(errors="replace"))
            check(lib.nvrtcGetCUBINSize(program, ct.byref(length)))
            out = ct.create_string_buffer(length.value)
            check(lib.nvrtcGetCUBIN(program, out))
            return out.raw
        finally:
            lib.nvrtcDestroyProgram(ct.byref(program))


def half(x):
    return np.ascontiguousarray(x, dtype="<f2").tobytes()


def matrix(a):
    """Pack 16x16 matrices as 32 lanes, each carrying two 8-wide MMA fragments."""
    o, i, y, x = a.shape
    tiled = a.reshape(o//16, 2, 8, i//16, 2, 4, 2, y, x)
    return half(tiled.transpose(7, 8, 3, 0, 2, 5, 1, 4, 6))


def pairs(a):
    # Each lane receives a pair from each half of the 16-channel vector.
    return a.reshape(-1, 2, 4, 2).transpose(0, 2, 1, 3)


def winograd(w):
    """F(2x2, 3x3). Transform the 3x3 filters once, before FP16 packing."""
    g = np.array([[1, 0, 0], [.5, .5, .5], [.5, -.5, .5], [0, 0, 1]], np.float32)
    return g @ w @ g.T


def pack(src, parameters):
    reference(src, 12)
    layers = [(w.numpy(), b.numpy()) for w, b in read_layers(src, device="cpu")]
    return pack_layers(layers, checked_weights(parameters))


def checked_weights(parameters, extra=None):
    d = weights(parameters, extra)
    with np.load(parameters, allow_pickle=False) as data:
        if set(data.files) != set(d):
            raise ValueError("Unexpected parameters for this model")
    return d


def pack_small(parameters, depth):
    return pack_layers(*small_layers(parameters, depth))


def small_layers(parameters, depth):
    if depth not in (4, 6, 12):
        raise ValueError("Use a 4-, 6- or 12-layer checkpoint")
    shapes = {f"layers.{i}.weight": (12 if i == depth-1 else 32, 3 if i == 0 else 32, 3, 3)
              for i in range(depth)}
    d = checked_weights(parameters, shapes)
    layers = []
    for i, name in enumerate(shapes):
        w = d[name]
        if i == 0:
            w = w - w.mean((2, 3), keepdims=True)
        elif i < depth-1:
            # Training uses 0.5 for the residual. The shared CUDA kernel uses 0.1.
            w = 5*w
        layers.append((w, np.zeros(len(w), np.float32)))
    return layers, d


def pack_layers(layers, d):
    w, b = layers[0]
    # Keep the initial RGB projection in FP32 to retain small differences.
    front = np.concatenate([w.transpose(2, 3, 1, 0).reshape(27, 32), b[None]], 0)
    blob = bytearray(front.astype("<f4").tobytes())
    for w, b in layers[1:-1]:
        blob += matrix(winograd(w)) + half(pairs(b))
    w, b = layers[-1]
    blob += matrix(np.pad(w, ((0, 4), (0, 0), (0, 0), (0, 0))))
    blob += half(pairs(np.pad(b, (0, 4))))

    # Inference stores 12 residuals followed by RGB and one spare channel.
    enc = d["encode.weight"].copy()
    enc[:, :3] -= enc[:, :3].mean((2, 3), keepdims=True)
    enc = np.concatenate((enc[:, 3:], enc[:, :3], np.zeros_like(enc[:, :1])), axis=1)
    blob += matrix(enc) + matrix(d["core.weight"])
    blob += matrix(np.pad(d["head.weight"], ((0, 4), (0, 0), (0, 0), (0, 0))))
    for v in d["bias"]:
        blob += half(np.concatenate((pairs(v), pairs(-np.maximum(v, .1*v))), axis=2))
    blob += half(pairs(np.pad(d["gain"].ravel(), (0, 4))))
    if len(blob) != 3584 + (len(layers)-2)*32832 + 15104:
        raise ValueError("Unexpected tensor parameters")
    return blob


def build(source, folder, parameters, library):
    dest = folder/"tensor"
    if dest.exists() or not (folder/"baseline"/"art13.cso").is_file():
        raise ValueError("Use a local pack from sparse.py without a tensor subdirectory")
    write_pack(dest, pack(source, parameters), library)


def write_pack(dest, data, library, depth=12):
    folder = dest.parent
    folder.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise ValueError(f"Use a new model directory: {dest}")
    kernel = Path(__file__).with_suffix(".cu").read_text(encoding="utf-8")
    if depth != 12:
        kernel = (f"#define BODY_LAYERS {depth-2}\n#define front_w96 front_w96_{depth}\n"
                  + kernel)
    binary = compile_cuda(kernel, library)
    with TemporaryDirectory(dir=folder) as tmp:
        out = Path(tmp)/"model"
        out.mkdir()
        (out/"weights.bin").write_bytes(data)
        (out/"win96.cubin").write_bytes(binary)
        out.rename(dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, nargs="?", help="Local 12x32 export for the full model")
    parser.add_argument("--small", type=int, choices=(4, 6), help="Standalone spatial layer count")
    parser.add_argument("folder", type=Path, help="Output root for the local models")
    parser.add_argument("--weights", type=Path)
    parser.add_argument("--nvrtc", type=Path,
                        default=Path(torch.__file__).parent/"lib"/"nvrtc64_120_0.dll")
    args = parser.parse_args()
    library = args.nvrtc.resolve(strict=True)
    if args.small and not args.source:
        name = f"small{args.small}"
        params = args.weights or Path(__file__).with_name(name+".npz")
        write_pack(args.folder/name, pack_small(params, args.small), library, args.small)
    elif args.source and not args.small:
        build(args.source, args.folder, args.weights or DEFAULT, library)
    else:
        parser.error("Specify either the local 12x32 shader or --small")
