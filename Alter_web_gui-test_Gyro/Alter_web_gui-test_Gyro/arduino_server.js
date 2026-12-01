const express = require('express');
const http = require('http');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const WebSocket = require('ws');
const path = require('path');

// Create Express app
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Serve static files
app.use(express.static(path.join(__dirname)));

// Configure serial port
const port = new SerialPort({
  path: 'COM5',
  baudRate: 9600,
});

// Create parser
const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

// Store the latest sensor data
let latestData = {
  accelerometer: { x: 0, y: 0, z: 0 },
  gyroscope: { x: 0, y: 0, z: 0 },
  timestamp: Date.now()
};

// Store calibration offsets
let calibrationOffsets = {
  accelerometer: { x: 0, y: 0, z: 0 },
  gyroscope: { x: 0, y: 0, z: 0 }
};

// Handle WebSocket connections
wss.on('connection', (ws) => {
  console.log('Client connected');
  
  // Send the latest data to the new client
  ws.send(JSON.stringify(applyCalibration(latestData)));
  
  // Handle client messages
  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      
      // Handle calibration request
      if (data.type === 'calibrate') {
        if (data.accelerometer) {
          calibrationOffsets.accelerometer = {
            x: latestData.accelerometer.x - (data.accelerometer.x || 0),
            y: latestData.accelerometer.y - (data.accelerometer.y || 0),
            z: latestData.accelerometer.z - (data.accelerometer.z || 0)
          };
        }
        
        if (data.gyroscope) {
          calibrationOffsets.gyroscope = {
            x: latestData.gyroscope.x - (data.gyroscope.x || 0),
            y: latestData.gyroscope.y - (data.gyroscope.y || 0),
            z: latestData.gyroscope.z - (data.gyroscope.z || 0)
          };
        }
        
        console.log('Calibration set via WebSocket:', calibrationOffsets);
        
        // Send calibration confirmation back to client
        ws.send(JSON.stringify({
          type: 'calibrationConfirmed',
          calibrationOffsets
        }));
      }
    } catch (error) {
      console.error('Error processing WebSocket message:', error);
    }
  });
  
  // Handle client disconnection
  ws.on('close', () => {
    console.log('Client disconnected');
  });
});

// Apply calibration offsets to sensor data
function applyCalibration(rawData) {
  const calibratedData = {
    ...rawData,
    accelerometer: {
      x: rawData.accelerometer.x - calibrationOffsets.accelerometer.x,
      y: rawData.accelerometer.y - calibrationOffsets.accelerometer.y,
      z: rawData.accelerometer.z - calibrationOffsets.accelerometer.z
    },
    gyroscope: {
      x: rawData.gyroscope.x - calibrationOffsets.gyroscope.x,
      y: rawData.gyroscope.y - calibrationOffsets.gyroscope.y,
      z: rawData.gyroscope.z - calibrationOffsets.gyroscope.z
    }
  };
  return calibratedData;
}

// Parse Arduino data
function parseArduinoData(data) {
  try {
    // Extract accelerometer data - new format: "Accel X: -1234 | Accel Y: 5678 | Accel Z: 9012"
    const accelMatch = data.match(/Accel X: ([-\d]+) \| Accel Y: ([-\d]+) \| Accel Z: ([-\d]+)/);
    if (accelMatch) {
      // Convert raw MPU6050 values to g (typical scale factor is 16384 for ±2g range)
      const scaleFactor = 16384.0;
      latestData.accelerometer = {
        x: parseFloat(accelMatch[1]) / scaleFactor,
        y: parseFloat(accelMatch[2]) / scaleFactor,
        z: parseFloat(accelMatch[3]) / scaleFactor
      };
    }
    
    // Extract gyroscope data - new format: "Gyro X: -1234 | Gyro Y: 5678 | Gyro Z: 9012"
    const gyroMatch = data.match(/Gyro X: ([-\d]+) \| Gyro Y: ([-\d]+) \| Gyro Z: ([-\d]+)/);
    if (gyroMatch) {
      // Convert raw MPU6050 values to degrees/sec (typical scale factor is 131 for ±250 deg/sec range)
      const scaleFactor = 131.0;
      latestData.gyroscope = {
        x: parseFloat(gyroMatch[1]) / scaleFactor,
        y: parseFloat(gyroMatch[2]) / scaleFactor,
        z: parseFloat(gyroMatch[3]) / scaleFactor
      };
    }
    
    // Update timestamp
    latestData.timestamp = Date.now();
    
    // Apply calibration offsets to data
    const calibratedData = applyCalibration(latestData);
    
    // Recalculate roll and pitch with calibrated data
    if (calibratedData.accelerometer.x !== 0 || 
        calibratedData.accelerometer.y !== 0 || 
        calibratedData.accelerometer.z !== 0) {
      calibratedData.roll = Math.atan2(calibratedData.accelerometer.y, calibratedData.accelerometer.z) * (180.0 / Math.PI);
      calibratedData.pitch = Math.atan2(-calibratedData.accelerometer.x, 
        Math.sqrt(calibratedData.accelerometer.y * calibratedData.accelerometer.y + 
        calibratedData.accelerometer.z * calibratedData.accelerometer.z)) * (180.0 / Math.PI);
    }
    
    // Broadcast the calibrated data to all connected clients
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify(calibratedData));
      }
    });
    
    console.log('Data updated:', JSON.stringify(calibratedData));
  } catch (error) {
    console.error('Error parsing data:', error);
    console.error('Received data:', data);
  }
}

// Listen for data from the serial port
parser.on('data', parseArduinoData);

// Handle errors
port.on('error', (err) => {
  console.error('Serial port error:', err.message);
});

// Create HTTP endpoint to get the latest data
app.get('/api/sensor-data', (req, res) => {
  res.json(latestData);
});

// Create HTTP endpoint for calibration
app.post('/api/calibrate', express.json(), (req, res) => {
  try {
    const { accelerometer, gyroscope } = req.body;
    
    if (accelerometer) {
      calibrationOffsets.accelerometer = {
        x: latestData.accelerometer.x - (accelerometer.x || 0),
        y: latestData.accelerometer.y - (accelerometer.y || 0),
        z: latestData.accelerometer.z - (accelerometer.z || 0)
      };
    }
    
    if (gyroscope) {
      calibrationOffsets.gyroscope = {
        x: latestData.gyroscope.x - (gyroscope.x || 0),
        y: latestData.gyroscope.y - (gyroscope.y || 0),
        z: latestData.gyroscope.z - (gyroscope.z || 0)
      };
    }
    
    console.log('Calibration set:', calibrationOffsets);
    
    res.json({ 
      success: true, 
      message: 'Calibration applied successfully',
      calibrationOffsets
    });
  } catch (error) {
    console.error('Calibration error:', error);
    res.status(400).json({ 
      success: false, 
      message: 'Error applying calibration',
      error: error.message
    });
  }
});

// Start the server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log('Listening for Arduino data on COM5...');
});