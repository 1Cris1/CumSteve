let itemsRE = 4;
let energyMM = 0;
// Variable para guardar el nombre (por defecto Steve Flores por si falla el internet)
let playerName = "Steve Flores"; 

// --- REPRODUCTOR DE MÚSICA DE FONDO ---
// Los navegadores bloquean el autoplay, así que esperamos al primer clic en la pantalla
document.body.addEventListener('click', function playBackgroundMusic() {
    const music = document.getElementById('bg-music');
    
    // Verificamos que el audio exista y esté pausado antes de darle play
    if (music && music.paused) {
        music.play().catch(error => {
            console.error("El navegador bloqueó el audio:", error);
        });
    }
    
    // Eliminamos este evento para que no intente darle play con cada clic adicional
    document.body.removeEventListener('click', playBackgroundMusic);
});

// --- NUEVA PARTE: CONEXIÓN A STEAM ---
document.addEventListener('DOMContentLoaded', () => {
    const steamLink = "https://steamcommunity.com/profiles/76561198880218739/";
    
    // CAMBIO AQUÍ: Usamos allorigins.win que funciona perfecto en Vercel para evitar bloqueos
    const proxyUrl = "https://api.allorigins.win/raw?url=" + encodeURIComponent(steamLink);
    
    const playerTag = document.getElementById('player-tag');
    const steamAvatar = document.getElementById('steam-avatar');

    // Cambiamos el texto temporalmente mientras carga
    if(playerTag) playerTag.innerText = "PLAYER: CONECTANDO...";

    fetch(proxyUrl)
        .then(response => response.text())
        .then(html => {
            // 1. Extraer el nombre de usuario
            const matchName = html.match(/<title>Steam Community :: (.*?)<\/title>/);
            if (matchName && matchName[1] && matchName[1] !== "Error") {
                playerName = matchName[1]; 
                if(playerTag) playerTag.innerText = `PLAYER: ${playerName.toUpperCase()}`;
            } else {
                if(playerTag) playerTag.innerText = `PLAYER: ${playerName}`;
            }

            // 2. Extraer la foto de perfil de Steam
            const matchImg = html.match(/<meta property="og:image" content="(.*?)"/);
            if (matchImg && matchImg[1] && steamAvatar) {
                // Reemplazamos el icono original del logro por la foto de perfil de Steam
                steamAvatar.src = matchImg[1];
            }
        })
        .catch(err => {
            console.error("Error al obtener datos de Steam:", err);
            if(playerTag) playerTag.innerText = `PLAYER: ${playerName}`;
        });
});
// --- FIN DE LA NUEVA PARTE ---

function collectItem(el) {
    if(el.style.opacity !== "0.2") {
        el.style.opacity = "0.2";
        itemsRE--;
        document.getElementById('re-count').innerText = itemsRE;
        if(itemsRE === 0) {
            document.getElementById('megaman-section').classList.remove('hidden');
        }
    }
}

function chargeEnergy() {
    if(energyMM < 100) {
        energyMM += 25;
        document.getElementById('energy-fill').style.height = energyMM + "%";
        if(energyMM >= 100) {
            document.getElementById('mc-section').classList.remove('hidden');
        }
    }
}

function craftSurprise() {
    document.getElementById('crafting-area').classList.add('hidden');
    document.getElementById('craft-result').classList.remove('hidden');
    
    // --- LÍNEA MODIFICADA PARA USAR EL NOMBRE DE STEAM ---
    document.getElementById('craft-btn').innerText = `¡FELIZ CUMPLEAÑOS ${playerName.toUpperCase()}!`;
    
    // Si tienes el id "ach-desc" en tu HTML, también actualiza el texto del logro de abajo
    const achDesc = document.getElementById('ach-desc');
    if(achDesc) {
        achDesc.innerText = `Sobreviviste un año más al apocalipsis. ¡Feliz cumple, ${playerName}!`;
    }
    // -----------------------------------------------------

    document.getElementById('final-msg').classList.remove('hidden');
    
    setTimeout(() => {
        document.getElementById('final-msg').scrollIntoView({ behavior: 'smooth' });
    }, 300);
}