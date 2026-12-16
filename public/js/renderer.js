export class Renderer {
  constructor(canvas, config) {
    this.canvas = canvas;
    this.config = config;
    this.ctx = canvas.getContext('2d');
    this.resize();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => this.resize());
    }
  }

  resize() {
    const dpr = Math.min(2, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
    const targetWidth = Math.round(this.config.width * dpr);
    const targetHeight = Math.round(this.config.height * dpr);
    if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) {
      this.canvas.width = targetWidth;
      this.canvas.height = targetHeight;
    }
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  render(state) {
    const ctx = this.ctx;
    if (!ctx) return;
    const { width, height, groundY } = this.config;
    ctx.clearRect(0, 0, width, height);

    const sky = ctx.createLinearGradient(0, 0, 0, groundY);
    sky.addColorStop(0, '#7ec8e3');
    sky.addColorStop(1, '#d9f2fb');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#ffe066';
    ctx.beginPath();
    ctx.arc(width - 110, 88, 42, 0, Math.PI * 2);
    ctx.fill();

    this.drawCloud(ctx, 150, 92, 1);
    this.drawCloud(ctx, 520, 128, 0.8);
    this.drawCloud(ctx, 800, 64, 0.62);

    ctx.fillStyle = '#6ab04c';
    ctx.fillRect(0, groundY, width, height - groundY);
    ctx.fillStyle = '#3f3f46';
    ctx.fillRect(0, groundY, width, 16);

    ctx.fillStyle = '#f4f4f5';
    const stripeOffset = (state.elapsedMs * 0.12) % 84;
    for (let x = -84; x < width + 84; x += 84) {
      ctx.fillRect(x - stripeOffset, groundY + 34, 46, 6);
    }

    this.drawEbike(ctx, state.player);
    for (const goose of state.geese) {
      this.drawGoose(ctx, goose);
    }

    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.font = 'bold 26px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`分数 ${state.score}`, 24, 20);
  }

  drawCloud(ctx, x, y, scale) {
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(x, y, 54 * scale, 22 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(x + 40 * scale, y - 12 * scale, 38 * scale, 24 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(x - 36 * scale, y - 6 * scale, 32 * scale, 20 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawEbike(ctx, player) {
    const x = player.x;
    const y = player.y;
    const w = player.width;
    const h = player.height;
    const wheelRadius = 10;
    const wheelY = y + h - wheelRadius;

    ctx.fillStyle = '#2f9e44';
    ctx.fillRect(x + 6, y + 12, w - 10, 13);
    ctx.fillStyle = '#1971c2';
    ctx.fillRect(x + 12, y + 4, 24, 10);
    ctx.fillStyle = '#343a40';
    ctx.fillRect(x + w - 12, y + 2, 4, 16);
    ctx.fillRect(x + w - 16, y - 2, 14, 4);

    ctx.fillStyle = '#f1f3f5';
    ctx.beginPath();
    ctx.arc(x + 18, y - 4, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ff922b';
    ctx.fillRect(x + 10, y - 1, 16, 5);

    ctx.fillStyle = '#343a40';
    ctx.beginPath();
    ctx.arc(x + wheelRadius + 4, wheelY, wheelRadius, 0, Math.PI * 2);
    ctx.arc(x + w - wheelRadius - 4, wheelY, wheelRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#adb5bd';
    ctx.beginPath();
    ctx.arc(x + wheelRadius + 4, wheelY, 4, 0, Math.PI * 2);
    ctx.arc(x + w - wheelRadius - 4, wheelY, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  drawGoose(ctx, goose) {
    const x = goose.x;
    const y = goose.y;
    const w = goose.width;
    const h = goose.height;

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#495057';
    ctx.lineWidth = 2;

    ctx.beginPath();
    ctx.ellipse(x + w * 0.42, y + h * 0.58, w * 0.36, h * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(x + w * 0.78, y + h * 0.28, w * 0.18, h * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ff922b';
    ctx.beginPath();
    ctx.moveTo(x + w * 0.92, y + h * 0.24);
    ctx.lineTo(x + w * 1.14, y + h * 0.32);
    ctx.lineTo(x + w * 0.92, y + h * 0.4);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#212529';
    ctx.beginPath();
    ctx.arc(x + w * 0.82, y + h * 0.22, 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#dee2e6';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.36, y + h * 0.56, w * 0.2, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ff922b';
    ctx.fillRect(x + w * 0.3, y + h - 6, 5, 6);
    ctx.fillRect(x + w * 0.52, y + h - 6, 5, 6);
  }
}
