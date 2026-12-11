#pragma once

#include <ESPAsyncWebServer.h>

class PhaseManager;
class Movement;
class Runner;
void registerStorageRoutes(AsyncWebServer& server, PhaseManager& phases, Movement& movement, Runner& runner);
