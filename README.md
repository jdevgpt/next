# NEXT · Noticias de Extremadura

Feed de noticias personal con aire de periódico y los colores de Extremadura.

**Web:** https://jdevgpt.github.io/next/

## Secciones
- **Portada** · resumen de todo.
- **Extremadura**, **Tierra de Barros**, **Almendralejo** · noticias de Google News.
- **Deportes** · CD Extremadura, Primera Federación, Segunda Federación (equipos extremeños), Tercera Federación Grupo 14 y otros deportes.
- **Clasificaciones** · clasificación, resultados por equipo, estadísticas y goleadores de Primera, Segunda (grupos con equipos extremeños) y Tercera Grupo 14 (datos de Wikipedia).

## Cómo se actualiza
1. Al abrir la web (y con el botón **Actualizar**) se piden las noticias en directo a Google News a través de un proxy CORS público, y las clasificaciones a la API de Wikipedia.
2. Si eso falla, se usa la copia guardada en `data/`, que regenera cada hora el workflow `.github/workflows/cache.yml`.
3. La cabecera indica la fecha y hora de la última actualización (punto verde = en directo, punto ámbar = copia guardada).

## Personalizar
Las búsquedas de cada sección y las páginas de Wikipedia están en `feeds.json`.
