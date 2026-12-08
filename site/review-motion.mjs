// Card movement is presentation only. The review session owns every decision.
export function createCardMotion(content, canStart, decide) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const normal = {transform:'none', boxShadow:'none'};
  let drag = null;
  let animation = null;

  function clearDrag() {
    if (!drag) return;
    const {card} = drag;
    drag = null;
    card.classList.remove('review-dragging');
    card.style.removeProperty('transform');
    card.style.removeProperty('box-shadow');
  }

  function reset() {
    clearDrag();
    animation?.cancel();
    animation = null;
  }

  function pose(card) {
    const style = getComputedStyle(card);
    return {transform:style.transform, boxShadow:style.boxShadow};
  }

  async function play(card, frames, duration, easing) {
    reset();
    if (reduced.matches || !card.animate) return;
    const effect = card.animate(frames,{duration,easing,fill:'both'});
    animation = effect;
    try { await effect.finished; }
    catch { /* A new gesture or closing the dialog cancels the effect. */ }
    finally {
      effect.cancel();
      if (animation === effect) animation = null;
    }
  }

  function leave(card, direction) {
    const end = {transform:`translateX(${direction * (innerWidth + 24)}px)`,boxShadow:'none'};
    return play(card,[pose(card),end],210,'cubic-bezier(.42,0,.8,.6)');
  }

  function enter(card, fromSide = 0) {
    if (!card) return;
    if (fromSide) {
      return play(card,[{transform:`translateX(${fromSide * (innerWidth + 24)}px)`},normal],
        210,'cubic-bezier(.16,.7,.3,1)');
    }
    return play(card,[{transform:'scale(.98)',opacity:.78},{transform:'scale(1)',opacity:1}],140,'ease-out');
  }

  function settle() {
    if (drag?.card.style.transform) {
      const {card} = drag;
      void play(card,[pose(card),normal],150,'ease-out');
    } else clearDrag();
  }

  function start(target, point, id) {
    const card = target.closest?.('[data-review-card]');
    if (!canStart() || !card || target.closest('a,button,summary,details') ||
        point.clientX <= 32 || point.clientX >= innerWidth - 32 ||
        (window.visualViewport?.scale ?? 1) > 1 || window.getSelection()?.isCollapsed === false) return;
    // Picking up a card during its return continues from the visible position.
    const transform = animation && getComputedStyle(card).transform;
    const offset = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
    reset();
    drag = {card,id,x:point.clientX,y:point.clientY,offset,width:card.offsetWidth};
    if (offset) move(point,id);
  }

  function move(point, id) {
    if (!drag || drag.id !== id) return;
    const dx = point.clientX - drag.x;
    const dy = point.clientY - drag.y;
    if (window.getSelection()?.isCollapsed === false || Math.abs(dy) > Math.max(12,Math.abs(dx) / 1.65)) return settle();
    if (reduced.matches || Math.abs(dx) < Math.abs(dy)) return;
    const x = drag.offset + dx;
    const fraction = Math.max(-1,Math.min(1,x / drag.width));
    drag.card.classList.add('review-dragging');
    drag.card.style.transform = `translateX(${x}px) rotate(${fraction * 2}deg)`;
    drag.card.style.boxShadow = `0 3px 12px rgb(32 39 51 / ${.035 + .09 * Math.abs(fraction)})`;
  }

  function release(point, id) {
    if (!drag || drag.id !== id) return;
    const dx = point.clientX - drag.x;
    const dy = point.clientY - drag.y;
    if (Math.abs(dx) < Math.max(64,Math.abs(dy) * 1.65)) return settle();
    if (!decide(dx > 0 ? 'save' : 'skip')) settle();
  }

  // Touch listeners stay passive so native vertical scroll, pinch and edge navigation win.
  content.addEventListener('touchstart',event => {
    if (event.touches.length !== 1) return settle();
    const finger = event.touches[0];
    start(event.target,finger,finger.identifier);
  },{passive:true});
  content.addEventListener('touchmove',event => {
    if (event.touches.length !== 1) return settle();
    const finger = event.touches[0];
    move(finger,finger.identifier);
  },{passive:true});
  content.addEventListener('touchend',event => {
    const finger = event.changedTouches[0];
    if (event.touches.length || !finger) return settle();
    release(finger,finger.identifier);
  },{passive:true});
  content.addEventListener('touchcancel',settle,{passive:true});

  content.addEventListener('pointerdown',event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    start(event.target,event,'mouse');
    if (drag?.id === 'mouse') {
      content.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
  });
  content.addEventListener('pointermove',event => { if (event.pointerType === 'mouse') move(event,'mouse'); });
  content.addEventListener('pointerup',event => { if (event.pointerType === 'mouse') release(event,'mouse'); });
  content.addEventListener('lostpointercapture',() => { if (drag?.id === 'mouse') settle(); });
  reduced.addEventListener('change',() => {
    if (reduced.matches) {
      animation?.finish();
      clearDrag();
    }
  });
  return {leave,enter,reset};
}
