// Ejemplo de gateway ESP32 (receptor ESP-NOW) para el Monitor de Bomberos.
// Recibe la estructura de cada nodo y la reenvía por USB (Serial) como una
// línea JSON, que es lo que espera servidor/app.py.
// Adáptalo a la estructura real que envían sus nodos.

#include <WiFi.h>
#include <esp_now.h>

typedef struct {
  uint8_t id;        // ID del bombero (1..N)
  float bpm;         // frecuencia cardiaca
  float temp;        // temperatura corporal en °C
  uint8_t caida;     // 1 si el acelerómetro detectó caída
  uint8_t bateria;   // porcentaje de batería del nodo
} Paquete;

void alRecibir(const esp_now_recv_info_t *info, const uint8_t *datos, int largo) {
  if (largo != sizeof(Paquete)) return;
  Paquete p;
  memcpy(&p, datos, sizeof(p));
  // Una línea por trama, terminada en salto de línea:
  // {"id":3,"bpm":131.0,"temp":37.9,"caida":1,"bat":72,"rssi":-61}
  Serial.printf("{\"id\":%u,\"bpm\":%.1f,\"temp\":%.1f,\"caida\":%u,\"bat\":%u,\"rssi\":%d}\n",
                p.id, p.bpm, p.temp, p.caida, p.bateria, info->rx_ctrl->rssi);
}

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  if (esp_now_init() != ESP_OK) {
    Serial.println("# error iniciando ESP-NOW");  // las líneas con # se ignoran
    return;
  }
  esp_now_register_recv_cb(alRecibir);
  Serial.println("# gateway listo");
}

void loop() {}
