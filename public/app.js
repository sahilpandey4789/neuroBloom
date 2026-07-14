// ---------- Theme toggle (persists across pages via localStorage) ----------
(function(){
  const htmlEl = document.documentElement;
  function applyTheme(theme){
    htmlEl.setAttribute('data-theme', theme);
    const btn = document.getElementById('themeToggle');
    if(btn) btn.textContent = theme === 'light' ? '☀️' : '🌙';
    localStorage.setItem('neurobloom-theme', theme);
  }
  applyTheme(localStorage.getItem('neurobloom-theme') || 'dark');
  window.addEventListener('DOMContentLoaded', ()=>{
    const btn = document.getElementById('themeToggle');
    if(btn){
      btn.textContent = htmlEl.getAttribute('data-theme') === 'light' ? '☀️' : '🌙';
      btn.addEventListener('click', ()=>{
        const next = htmlEl.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
        applyTheme(next);
      });
    }
  });
})();

// ---------- Confetti / bloom burst (call from any CTA) ----------
function bloomBurst(x, y){
  const colors = ['#D66BA6','#F0A0CB','#7BAE97','#9CC7B0','#F0C267'];
  for(let i=0;i<16;i++){
    const p = document.createElement('div');
    const angle = (Math.PI*2/16)*i + Math.random()*0.3;
    const dist = 60 + Math.random()*70;
    const size = 5 + Math.random()*6;
    p.style.cssText = `position:fixed; left:${x}px; top:${y}px; width:${size}px; height:${size}px;
      background:${colors[i%colors.length]}; border-radius:50%; pointer-events:none; z-index:9999;
      transition:transform 0.8s cubic-bezier(.2,.7,.3,1), opacity 0.8s ease;`;
    document.body.appendChild(p);
    requestAnimationFrame(()=>{
      p.style.transform = `translate(${Math.cos(angle)*dist}px, ${Math.sin(angle)*dist}px) scale(0.3)`;
      p.style.opacity = '0';
    });
    setTimeout(()=>p.remove(), 850);
  }
}
window.addEventListener('DOMContentLoaded', ()=>{
  document.querySelectorAll('.cta-btn').forEach(btn=>{
    btn.addEventListener('click', (e)=>{
      bloomBurst(e.clientX, e.clientY);
    });
  });
});

// ---------- Scroll progress bar ----------
window.addEventListener('DOMContentLoaded', ()=>{
  const bar = document.createElement('div');
  bar.id = 'scrollProgress';
  bar.style.cssText = 'position:fixed; top:0; left:0; height:3px; width:0%; z-index:999; background:linear-gradient(90deg,var(--bloom-soft),var(--gold)); transition:width .1s ease;';
  document.body.appendChild(bar);
  window.addEventListener('scroll', ()=>{
    const h = document.documentElement;
    const pct = (h.scrollTop) / (h.scrollHeight - h.clientHeight) * 100;
    bar.style.width = pct + '%';
  });
});

// ---------- Ambient mesh background (inserted on every page) ----------
window.addEventListener('DOMContentLoaded', ()=>{
  const mesh = document.createElement('div');
  mesh.className = 'mesh-bg';
  mesh.innerHTML = '<span></span><span></span><span></span>';
  document.body.prepend(mesh);

  // ---------- Scroll reveal ----------
  const revealEls = document.querySelectorAll('.reveal');
  const io = new IntersectionObserver((entries)=>{
    entries.forEach(e=>{
      if(e.isIntersecting){ e.target.classList.add('in'); io.unobserve(e.target); }
    });
  }, { threshold: 0.15 });
  revealEls.forEach(el=>io.observe(el));

  // ---------- Active nav link ----------
  const path = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-links a').forEach(a=>{
    if(a.getAttribute('href') === path) a.classList.add('active');
  });

  // ---------- Cursor glow (desktop only, subtle) ----------
  if(window.matchMedia('(pointer:fine)').matches){
    const glow = document.createElement('div');
    glow.style.cssText = 'position:fixed; width:340px; height:340px; border-radius:50%; pointer-events:none; z-index:0; background:radial-gradient(circle, rgba(214,107,166,0.10), transparent 70%); transform:translate(-50%,-50%); transition:opacity .3s;';
    document.body.appendChild(glow);
    let raf = null;
    window.addEventListener('mousemove', (e)=>{
      if(raf) return;
      raf = requestAnimationFrame(()=>{
        glow.style.left = e.clientX + 'px';
        glow.style.top = e.clientY + 'px';
        raf = null;
      });
    });
  }
});
