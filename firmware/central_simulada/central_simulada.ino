#include <WiFi.h>
#include <esp_now.h>

typedef struct {
  int id;
  float fc;
  float temp;
  int alerta;
} Mensaje;

Mensaje msg;

void alRecibir(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  memcpy(&msg, data, sizeof(msg));
  Serial.printf("Bombero %d | FC: %.1f | Temp: %.1f | Alerta: %d\n",
                msg.id, msg.fc, msg.temp, msg.alerta);
}

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  esp_now_init();
  esp_now_register_recv_cb(alRecibir);
}

void loop() {}