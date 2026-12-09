document.querySelectorAll('[data-year]').forEach(el=>el.textContent=new Date().getFullYear());
document.querySelectorAll('a[target="_blank"]').forEach(a=>{a.rel='noopener noreferrer';});
