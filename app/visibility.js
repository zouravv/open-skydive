// Only restore a window we parked ourselves. User-initiated hides take priority.
class Visibility {
  // As an overlay the bar never hides during a task. Windows leaves it out of
  // screenshots, so the model sees what is underneath.
  constructor(win, overlay = false) {
    this.win = win;
    this.overlay = overlay;
  }
  contains(point) {
    const b = this.win.getBounds();
    return (
      point.x >= b.x &&
      point.y >= b.y &&
      point.x < b.x + b.width &&
      point.y < b.y + b.height
    );
  }
  // Let a click land on the app behind the bar, then make the bar solid again.
  parkOverlay(point) {
    if (this.win.isDestroyed() || !this.win.isVisible()) return false;
    if (point) {
      if (!this.contains(point)) return false;
      this.through = true;
      this.win.setIgnoreMouseEvents(true);
      return true;
    }
    this.win.moveTop();
    if (this.unseen) return false;
    this.unseen = true;
    this.win.setContentProtection(true);
    return true;
  }
  solid() {
    if (!this.through) return;
    this.through = false;
    if (!this.win.isDestroyed()) this.win.setIgnoreMouseEvents(false);
  }
  // Automatic listening can hand focus back before the first paint on Windows.
  showOnReady(activate, listening, platform = process.platform) {
    if (platform !== "win32" || !listening) return activate();
    if (!this.parked && !this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
  park(point) {
    if (this.overlay) return this.parkOverlay(point);
    if (this.win.isDestroyed() || !this.win.isVisible() || this.win.isFocused())
      return false;
    if (point && !this.contains(point)) return false;
    this.parked = true;
    this.win.hide();
    return true;
  }
  // Temporarily reveal a bar we hid for capture. Hide it again before
  // rechecking the target, unless the user has taken focus.
  review(visible) {
    if (!this.parked || this.win.isDestroyed()) return;
    if (visible) this.win.showInactive();
    else if (!this.win.isFocused()) this.win.hide();
  }
  restore() {
    this.solid();
    if (this.unseen) {
      this.unseen = false;
      if (!this.win.isDestroyed()) this.win.setContentProtection(false);
    }
    if (!this.parked) return;
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
}

function watchActiveWindow(win, onActive, intervalMs = 200) {
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isFocused()) onActive();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { Visibility, watchActiveWindow };
