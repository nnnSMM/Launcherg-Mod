"""Offline ArtFlow-inspired training. No extra branches are shipped to D3D11."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

from PIL import Image
import torch
from torch import nn
import torch.nn.functional as F
from torch.nn.utils import parametrize


class RepKernel(nn.Module):
    """Add axial, pointwise and diagonal branches to a pretrained kernel."""
    def __init__(self, weight):
        super().__init__()
        out, inp, h, w = weight.shape
        assert h == w == 3 and out == inp
        self.row = nn.Parameter(weight.new_zeros(out, inp, 1, 3))
        self.col = nn.Parameter(weight.new_zeros(out, inp, 3, 1))
        self.center = nn.Parameter(weight.new_zeros(out, inp))
        self.identity = nn.Parameter(weight.new_zeros(out))

    def forward(self, weight):
        # Fuse the branches before convolution, including both uses of a
        # shared layer. The zeros preserve a pretrained network exactly.
        point = self.center + torch.diag(self.identity)
        return weight + 0.5*(F.pad(self.row, (0, 0, 1, 1)) +
                             F.pad(self.col, (1, 1, 0, 0)) +
                             F.pad(point[:, :, None, None], (1, 1, 1, 1)))


def branch_kernels(body):
    for i in range(len(body)):
        parametrize.register_parametrization(body, str(i), RepKernel(body[i]))


def png_weights(data):
    """One compression measurement per training patch before augmentation."""
    def weight(image):
        with BytesIO() as buf:
            Image.fromarray(image).save(buf, format="PNG", compress_level=6)
            return buf.tell() / (image.shape[0]*image.shape[1])

    with ThreadPoolExecutor(max_workers=4) as workers:
        values = list(workers.map(weight, data.cpu().numpy()))
    return torch.tensor(values, device=data.device)


def sobel(device):
    dx = torch.tensor([[-1., 0., 1.], [-2., 0., 2.], [-1., 0., 1.]], device=device)
    return torch.stack((dx, dx.T))[:, None].repeat(3, 1, 1, 1)


def edge_penalty(prediction, target, filters):
    def edges(x):
        # Use the true neighbours of the centre crop, without a black border.
        z = F.conv2d(x[:, :, 11:-11, 11:-11], filters, groups=3)
        return z.reshape(len(x), 3, 2, *z.shape[-2:]).abs().sum(2)

    diff = edges(prediction) - edges(target)
    return 0.10*diff.abs().mean() + 0.05*diff.mean().abs()


def phase_loss(pred, target, teacher):
    """Use supervision only on the three unknown within-block Haar contrasts."""
    def split(x):
        phases = F.pixel_unshuffle(x, 2).reshape(len(x), 3, 4, x.size(2)//2, x.size(3)//2)
        a, b, c, d = phases.unbind(2)
        return 0.5*torch.stack((a-b+c-d, a+b-c-d, a-b-c+d), dim=2)

    error = split(pred-target)
    ref = split(target)
    bias = split(teacher-target)
    # Each phase has its own reliability. Trust the teacher most where its
    # error is small relative to the actual detail or the quantization floor.
    scale = 2/255 + 0.25*ref.abs()
    trust = 0.8*scale/(scale + bias.abs())
    return ((1-trust)*error.abs() + trust*(error-bias).abs() + 6*error.square()).mean()


def mix_glyphs(data, fonts, count=4096):
    """Overlay new glyphs on training backgrounds, before the 2x2 reduction."""
    import random
    from PIL import ImageDraw, ImageFont

    randomizer = random.Random(11482)
    sizes = range(18, 61, 3)
    faces = [ImageFont.truetype(str(font), size) for font in fonts for size in sizes]
    alphabet = "あえおかきくけこがぎぐげござじずぜぞたちつてとなにぬねのはひふへほばびぶべぼまみむめもやゆよらりるれろアイウエオカキクケコ言葉夜月星海風空桜街愛君声花夢笑顔世界大好時間学校行帰東京大阪疑問電話秋春朝"
    masks = []
    for _ in range(count):
        face = randomizer.choice(faces)
        left = randomizer.randint(-face.size//2, 9)
        top = randomizer.randint(-face.size//2, 32)
        outline = randomizer.choice((0, 0, 1, 2, 2, 3, 4))
        rows = [(x, y, randomizer.choice(alphabet))
                for x in range(left, 80, face.size+2)
                for y in range(top, 80, face.size+4)]
        layers = []
        for width in (outline, 0):
            canvas = Image.new("L", (80, 80))
            brush = ImageDraw.Draw(canvas)
            for x, y, c in rows:
                brush.text((x, y), c, font=face, fill=255, stroke_width=width, anchor="lt")
            layers.append(torch.frombuffer(bytearray(canvas.tobytes()), dtype=torch.uint8).view(80, 80))
        masks.append(torch.stack(layers, dim=-1))
    generator = torch.Generator(device=data.device).manual_seed(15361)

    def uniform(*shape):
        return torch.rand(*shape, device=data.device, generator=generator)

    index = torch.randint(len(data), (count,), device=data.device, generator=generator)
    result = []
    for idx, chunk in zip(index.split(256), torch.stack(masks).split(256)):
        background = data[idx].float()/255
        stroke, fill = (chunk.to(data.device).float()/255).split(1, dim=3)
        shape = (len(idx), 1, 1)
        light = uniform(*shape, 1) > .24
        dark = uniform(*shape, 3)*.26
        bright = 1-uniform(*shape, 3)*.18
        ink = torch.where(light, bright, dark)
        edge = torch.where(light, dark, bright)
        background = torch.lerp(background, edge, .2 + .6*uniform(*shape, 1))
        # PIL includes the glyph interior in the stroke mask.
        rgb = background*(1-stroke) + edge*(stroke-fill) + ink*fill
        result.append((rgb*255).round().clamp(0, 255).byte())
    return torch.cat(result)
