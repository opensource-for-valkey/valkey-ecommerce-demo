// Minimal stand-in for wowjs (only BannerThree uses it). The wowjs package is a browser script with
// no module exports, and loading it with eval is blocked by the site's Content Security Policy
// (script-src 'self'). This reveals `.wow` elements with animate.css classes as they scroll into view.
export class WOW {
  constructor({ boxClass = 'wow', animateClass = 'animated', offset = 0 } = {}) {
    this.config = { boxClass, animateClass, offset };
    this.observer = null;
  }

  init() {
    if (typeof document === 'undefined') return;
    this.observer?.disconnect();
    const { boxClass, animateClass, offset } = this.config;
    const boxes = [...document.querySelectorAll(`.${boxClass}`)];
    const show = (el) => {
      el.style.visibility = 'visible';
      el.classList.add(animateClass);
    };
    if (typeof IntersectionObserver === 'undefined') {
      boxes.forEach(show);
      return;
    }
    this.observer = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        show(e.target);
        this.observer.unobserve(e.target);
      });
    }, { rootMargin: `0px 0px -${offset}px 0px` });
    boxes.forEach((el) => {
      if (!el.classList.contains(animateClass)) el.style.visibility = 'hidden';
      this.observer.observe(el);
    });
  }
}
