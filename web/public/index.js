(function() {
    var scripts = [];
    if (cheatsEnabled) {
        scripts.push('modules/cheats.js');
    }
    scripts.push('engine/engine-bundle.js');

    if (typeof importScripts === 'function') {
        importScripts.apply(null, scripts);
    } else {
        var loadNext = function(i) {
            if (i < scripts.length) {
                var s = document.createElement('script');
                s.src = scripts[i];
                s.async = false; // Ensure deterministic execution order
                s.onload = function() { loadNext(i + 1); };
                s.onerror = function() { console.error('Failed to load script: ' + scripts[i]); };
                document.body.appendChild(s);
            }
        };
        loadNext(0);
    }
})();
