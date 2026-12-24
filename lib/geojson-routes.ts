// Lädt Schifffahrtsrouten aus dem exportierten GeoJSON-File

import { unstable_cache } from 'next/cache'
import { Station } from './lakes-config'

export interface RouteCoordinate {
  lat: number
  lon: number
}

export interface ShipRouteData {
  id: string
  name?: string
  ref?: string
  coordinates: RouteCoordinate[]
  type?: string
}

interface GeoJSONFeature {
  type: string
  properties: {
    '@id'?: string
    name?: string
    ref?: string
    route?: string
    [key: string]: any
  }
  geometry: {
    type: string
    coordinates: number[][][] | number[][] // MultiLineString oder LineString
  }
}

interface GeoJSON {
  type: string
  features: GeoJSONFeature[]
}

/** Routes of a GeoJSON FeatureCollection (LineString/MultiLineString); pure, for browser and server. */
export function parseRoutesGeoJSON(geojson: GeoJSON): ShipRouteData[] {
  const routes: ShipRouteData[] = []

  geojson.features.forEach((feature, index) => {
    // Extrahiere ID und Name aus Properties
    const baseId = feature.properties['@id']?.replace('relation/', '') || 
                   feature.properties['@id']?.replace('way/', '') || 
                   `route-${index}`
    const baseName = feature.properties.name || 
                    feature.properties.ref || 
                    feature.properties['seamark:name'] || 
                    `Route ${index + 1}`
    const baseRef = feature.properties.ref

    // Verarbeite MultiLineString oder LineString
    if (feature.geometry.type === 'MultiLineString') {
      // MultiLineString: Jede LineString wird als separate Route behandelt
      const multiCoords = feature.geometry.coordinates as number[][][]
      multiCoords.forEach((lineString, lineIndex) => {
        const coordinates: RouteCoordinate[] = []
        
        lineString.forEach((coord) => {
          // GeoJSON verwendet [lon, lat], wir brauchen [lat, lon]
          const [lon, lat] = coord
          coordinates.push({ lat, lon })
        })

        // Alle Routen hinzufügen, auch wenn sie nur einen Punkt haben
        if (coordinates.length > 0) {
          routes.push({
            id: `geojson-${baseId}-${lineIndex}`,
            name: multiCoords.length > 1 ? `${baseName} (Teil ${lineIndex + 1})` : baseName,
            ref: baseRef,
            coordinates,
            type: feature.properties.route || 'ferry',
          })
        }
      })
    } else if (feature.geometry.type === 'LineString') {
      // LineString: Array von Koordinaten
      const coordinates: RouteCoordinate[] = []
      const lineCoords = feature.geometry.coordinates as number[][]
      
      lineCoords.forEach((coord) => {
        // GeoJSON verwendet [lon, lat], wir brauchen [lat, lon]
        const [lon, lat] = coord
        coordinates.push({ lat, lon })
      })

      // Alle Routen hinzufügen, auch wenn sie nur einen Punkt haben
      if (coordinates.length > 0) {
        routes.push({
          id: `geojson-${baseId}`,
          name: baseName,
          ref: baseRef,
          coordinates,
          type: feature.properties.route || 'ferry',
        })
      }
    }
  })

  console.log(`Gefundene Routen aus GeoJSON: ${routes.length}`)
  return routes
}

/**
 * Lädt Schifffahrtsrouten aus dem GeoJSON-File
 */
export async function loadRoutesFromGeoJSON(geojsonPath: string = '/data/zurichsee.geojson'): Promise<ShipRouteData[]> {
  try {
    // Lade das GeoJSON-File
    const response = await fetch(geojsonPath)
    if (!response.ok) {
      throw new Error(`Fehler beim Laden des GeoJSON-Files ${geojsonPath}: ${response.statusText}`)
    }

    const geojson: GeoJSON = await response.json()
    console.log('GeoJSON geladen:', geojson.features.length, 'Features')

    return parseRoutesGeoJSON(geojson)
  } catch (error) {
    console.error('Fehler beim Laden der Routen aus GeoJSON:', error)
    return []
  }
}

/**
 * Lädt Ferry-Stationen aus GeoJSON (Points mit ferry stop role)
 */
export async function loadFerryStationsFromGeoJSON(geojsonPath: string): Promise<Station[]> {
  try {
    const response = await fetch(geojsonPath)
    if (!response.ok) {
      console.warn(`GeoJSON für Stationen nicht verfügbar: ${response.statusText}`)
      return []
    }

    const stations = parseFerryStationsGeoJSON(await response.json())
    console.log(`📍 ${stations.length} Ferry-Stationen aus GeoJSON geladen`)
    return stations
  } catch (error) {
    console.warn('Fehler beim Laden der Ferry-Stationen aus GeoJSON:', error)
    return []
  }
}

/** Ferry stations of a GeoJSON FeatureCollection (named stop points); pure, for browser and server. */
export function parseFerryStationsGeoJSON(geojson: GeoJSON): Station[] {
  const stations: Station[] = []

  geojson.features.forEach((feature) => {
    // Suche nach Point-Geometrien mit ferry-bezogenen Eigenschaften
    if (feature.geometry.type === 'Point' &&
        feature.properties &&
        feature.geometry.coordinates) {

      const props = feature.properties

      // Prüfe auf verschiedene ferry/stop Indikatoren
      const hasFerryRelation = props['@relations']?.some((rel: any) =>
        rel.role === 'stop' &&
        (rel.reltags?.route === 'ferry' ||
         rel.reltags?.operator === 'SGV' ||
         rel.reltags?.operator === 'ZSG' ||
         rel.reltags?.operator === 'SGG')
      )
      
      // Prüfe auch direkt auf ferry_terminal (für Greifensee und andere)
      const isFerryTerminal = props.amenity === 'ferry_terminal' || 
                              props.ferry === 'yes' ||
                              props['public_transport'] === 'station' ||
                              props['public_transport'] === 'stop_position'
      
      // Prüfe zuerst, ob die Station einen Namen hat
      const name = props.name || props['seamark:name'] || props['@name'] || ''
      
      // Wenn die Station nur durch Relations erkannt wird, aber keinen Namen hat, überspringe sie
      // Nur Stationen mit ferry_terminal/stop_position sollten auch ohne Namen geladen werden (falls sie später einen Namen bekommen)
      if (!name || name.trim() === '') {
        // Überspringe Stationen ohne Namen, die nur durch Relations erkannt werden
        if (hasFerryRelation && !isFerryTerminal) {
          return
        }
        // Für ferry_terminal/stop_position Stationen ohne Namen: überspringe ebenfalls
        // (diese sollten im GeoJSON benannt sein)
        if (isFerryTerminal) {
          console.warn(`⚠️ Ferry-Terminal ohne Namen übersprungen: (${props.latitude || '?'}, ${props.longitude || '?'})`)
          return
        }
      }
      
      const isFerryStop = hasFerryRelation || isFerryTerminal

      if (isFerryStop) {
        const coords = feature.geometry.coordinates
        // GeoJSON Point coordinates sind immer [lon, lat]
        let lon: number, lat: number
        if (Array.isArray(coords[0]) && typeof coords[0][0] === 'number') {
          // Verschachteltes Array: [[lon, lat]]
          const firstCoord = coords[0] as number[]
          lon = firstCoord[0]
          lat = firstCoord[1]
        } else {
          // Flaches Array: [lon, lat]
          const flatCoords = coords as unknown as number[]
          lon = flatCoords[0]
          lat = flatCoords[1]
        }

        // Bereinige den Namen - behalte SGV-spezifische Namen
        let cleanName = name
          .replace(/^\d+:\s*/, '') // Entferne führende Zahlen (z.B. "3600: ")
          .replace(/\s*Kurs\s*\d+(?:,\d+)*$/, '') // Entferne Kursnummern am Ende
          .trim()

        // Spezielle Behandlung für bekannte Stationen - aber behalte die spezifischen Namen
        // Die GeoJSON-Namen sollten bereits korrekt sein, wir müssen sie nur normalisieren
        const finalName = cleanName

        stations.push({
          name: finalName,
          latitude: lat,
          longitude: lon,
          uic_ref: props.uic_ref || undefined // UIC-Ref aus GeoJSON falls vorhanden
        })
      }
    }
  })

  return stations
}

/**
 * Lädt Ferry-Stationen mit Next.js unstable_cache
 */
export async function getCachedFerryStations(geojsonPath: string): Promise<Station[]> {
  if (typeof window === 'undefined') {
    const getCachedStations = unstable_cache(
      async () => loadFerryStationsFromGeoJSON(geojsonPath),
      [`geojson-stations-${geojsonPath}`],
      {
        revalidate: 86400, // 24 Stunden
        tags: ['geojson-stations']
      }
    )

    return getCachedStations()
  } else {
    return loadFerryStationsFromGeoJSON(geojsonPath)
  }
}

/**
 * Lädt Routen mit Next.js unstable_cache (24 Stunden)
 */
export async function getCachedGeoJSONRoutes(geojsonPath: string = '/data/zurichsee.geojson'): Promise<ShipRouteData[]> {
  // Verwende unstable_cache für server-seitiges Caching
  // Nur server-seitig verfügbar, daher Fallback für Client
  if (typeof window === 'undefined') {
    const getCachedRoutes = unstable_cache(
      async () => loadRoutesFromGeoJSON(geojsonPath),
      [`geojson-routes-${geojsonPath}`],
      {
        revalidate: 86400, // 24 Stunden
        tags: ['geojson-routes']
      }
    )
    
    return getCachedRoutes()
  } else {
    // Client-seitig: Direkter Load (Browser-Cache wird verwendet)
    return loadRoutesFromGeoJSON(geojsonPath)
  }
}
