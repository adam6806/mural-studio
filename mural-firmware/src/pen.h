#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include <Preferences.h>
const int RETRACT_DISTANCE = 20;
class Pen {
    private:
    Servo *servo;
    Preferences preferences;
    int penDistance = -1;
    int manualDownAngle = -1;
    int upAngle = 90;
    int slowSpeedDegPerSec = 90;
    int currentPosition = 90;
    public:
    Pen();
    void setRawValue(int rawValue);
    void setPenDistance(int value);
    void setAngles(int up, int down);
    int getUpAngle() const;
    int getDownAngle() const;
    int getAngle() const;
    void slowUp();
    void slowDown();
};
#endif
