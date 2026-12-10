const Guidance = (() => {
  const presets = {
    Altitude:'Compare how high the aircraft was with the altitude it was told to hold. A rangefinder measures distance along the sensor’s beam.',
    Attitude:'Compare measured tilt with the controller’s target. Roll tilts the aircraft sideways. Pitch tilts its nose up or down.',
    Speed:'See speed over the ground and the estimator’s north, east, and down velocity components.',
    Power:'See battery voltage, current draw, charge used, and the reported charge remaining during the recording.',
    'GPS quality':'Check the fix type, satellite count, and estimated horizontal accuracy around mode changes or warnings.',
    'Position comparison':'See how far the GPS receiver position and the controller’s estimated position were apart at nearby timestamps.',
    'Optical flow':'See how quickly the ground image appeared to move, how strong the sensor’s report was, and the measured body rotation.',
    'EKF innovations':'An innovation is the difference between a measurement and the estimator’s prediction. Look for changes around source switches or faults.',
    'Range & landing':'See how the rangefinder reported distance and whether the precision-landing system acquired a target.',
    'RC inputs':'See the recorded receiver channel inputs. The channel’s function depends on the aircraft’s configuration.',
    'PX4 position':'Compare altitude with local north, east, and down position from the estimator’s reference point.',
    'PX4 velocity':'Compare receiver ground speed with the estimator’s north, east, and down velocity.',
    'PX4 power':'See voltage, current draw, and the reported fraction of charge remaining.'
  };
  const fields = {
    'POS.RelHomeAlt':['Altitude above home','The flight controller’s estimated height relative to its recorded home reference.'],
    'CTUN.Alt':['Controller altitude','The altitude estimate used by the altitude controller.'],
    'CTUN.DAlt':['Target altitude','The altitude the controller was trying to reach or hold.'],
    'GPS.Alt':['GPS altitude','Altitude reported by the GPS receiver. Its datum can differ from home-relative altitude.'],
    'GPS.Spd':['GPS ground speed','Horizontal speed over the ground reported by the receiver.'],
    'GPS.Status':['GPS fix type','Common codes include 2 for a 2D fix and 3 for a 3D fix. Higher codes can indicate corrected solutions such as RTK.'],
    'GPS.NSats':['GPS satellites','Number of satellites reported for this receiver.'],
    'GPS.HDop':['GPS HDOP','Horizontal dilution of precision describes satellite geometry. Lower is better geometry. The value has no distance unit.'],
    'GPA.HAcc':['Reported horizontal accuracy','The receiver’s estimate of horizontal position uncertainty.'],
    'ATT.Roll':['Measured roll','Side-to-side tilt estimated by the controller.'],
    'ATT.DesRoll':['Target roll','Side-to-side tilt requested by the attitude controller.'],
    'ATT.Pitch':['Measured pitch','Nose-up or nose-down tilt estimated by the controller.'],
    'ATT.DesPitch':['Target pitch','Pitch requested by the attitude controller.'],
    'XKF1.VN':['Estimated north velocity','Positive values indicate motion toward the north.'],
    'XKF1.VE':['Estimated east velocity','Positive values indicate motion toward the east.'],
    'XKF1.VD':['Estimated down velocity','Positive values indicate descent.'],
    'XKF3.IVN':['North velocity innovation','The north velocity difference used by the estimator when comparing a measurement with its prediction.'],
    'XKF3.IVE':['East velocity innovation','The east velocity difference used by the estimator when comparing a measurement with its prediction.'],
    'XKF3.IPN':['North position innovation','The north position difference used by the estimator when comparing a measurement with its prediction.'],
    'XKF3.IPE':['East position innovation','The east position difference used by the estimator when comparing a measurement with its prediction.'],
    'BAT.Volt':['Battery voltage','Measured pack voltage. It can sag temporarily when current draw rises.'],
    'BAT.Curr':['Battery current','Instantaneous current measured by the battery monitor.'],
    'BAT.CurrTot':['Charge used','Current accumulated over time, in the unit shown on the plot.'],
    'BAT.RemPct':['Reported charge remaining','The battery monitor’s estimate of charge left, expressed as a percentage.'],
    'OF.Qual':['Optical flow quality','Quality reported by the flow sensor on a 0–255 scale. A high value indicates a strong sensor report.'],
    'OF.flowX':['Optical flow X','Apparent angular image motion measured on the flow sensor’s X axis.'],
    'OF.flowY':['Optical flow Y','Apparent angular image motion measured on the flow sensor’s Y axis.'],
    'OF.bodyX':['Body rotation X','The body rotation rate reported with the optical flow sample for its X axis.'],
    'RFND.Dist':['Rangefinder distance','Distance along the rangefinder’s beam. A tilted sensor measures a slant distance.'],
    'RFND.Stat':['Rangefinder status','ArduPilot codes are 0 disconnected, 1 no data, 2 too close, 3 too far, and 4 good.'],
    'PL.TAcq':['Landing target acquired','A value of 1 records target acquisition. A value of 0 records that the estimator did not have an acquired target.'],
    'PL.pX':['Landing target X offset','The target’s estimated X position relative to the vehicle. Pair this with target acquisition.'],
    'Derived.GPSPositionSeparation':['GPS-to-estimate separation','Horizontal distance between GPS receiver 0 and the nearest controller position within 250 ms. Both streams may use GPS.'],
    'vehicle_global_position.alt':['Estimated global altitude','Altitude from the PX4 global-position estimate relative to mean sea level.'],
    'vehicle_local_position.x':['Local north position','Distance north of the estimator’s local reference point.'],
    'vehicle_local_position.y':['Local east position','Distance east of the estimator’s local reference point.'],
    'vehicle_local_position.z':['Local down position','Positive is down in the local North–East–Down coordinate system.'],
    'vehicle_local_position.vx':['Estimated north velocity','Positive values indicate motion toward the north.'],
    'vehicle_local_position.vy':['Estimated east velocity','Positive values indicate motion toward the east.'],
    'vehicle_local_position.vz':['Estimated down velocity','Positive values indicate descent.'],
    'sensor_gps.vel_m_s':['GPS ground speed','Horizontal speed over the ground reported by the receiver.'],
    'battery_status.voltage_v':['Battery voltage','Measured battery pack voltage.'],
    'battery_status.current_a':['Battery current','Instantaneous current measured or estimated by the battery monitor.'],
    'battery_status.remaining':['Reported charge remaining','Fraction of charge reported by PX4. For example, 0.75 corresponds to 75%.']
  };

  const ENABLED={0:'Disabled',1:'Enabled'};
  const AP_PARAMS = {
    ARMING_SKIPCHK:['Bitmask of checks skipped before arming.',{0:'No checks skipped', '-1':'Skip non-mandatory checks'}],
    ARMING_CHECK:['Selects the pre-arm checks on older ArduPilot firmware.',{0:'Checks disabled',1:'All checks enabled'}],
    ARMING_NEED_LOC:['Controls whether an absolute position is required before arming.',{0:'Location not required',1:'Location required'}],
    FS_EKF_ACTION:['Action requested by ArduCopter when the EKF failsafe triggers.',
      {0:'Report only',1:'Land if the mode requires position',2:'Alt Hold if the mode requires position',3:'Land in any mode'}],
    FS_EKF_THRESH:['Sets the uncertainty threshold used in arming checks and the EKF failsafe.',
      {0:'Disabled',0.6:'Strict',0.8:'Default threshold',1:'Relaxed'}],
    FS_THR_ENABLE:['Selects the response to a loss of radio control.',{0:'Disabled'}],
    FS_GCS_ENABLE:['Selects whether loss of the ground-station connection triggers a failsafe.',{0:'Disabled'}],
    EK3_SRC_OPTIONS:['Bitmask controlling how EKF3 selects and combines configured navigation sources.'],
    EK3_FLOW_USE:['Controls how EKF3 uses optical flow.',{0:'Disabled',1:'Navigation',2:'Terrain estimation'}],
    FLOW_TYPE:['Selects the optical flow sensor or input backend.',
      {0:'None',1:'PX4Flow',2:'Pixart',3:'Bebop',4:'CXOF',5:'MAVLink',6:'DroneCAN',7:'MSP',8:'UPFLOW',10:'SITL'}],
    FLOW_OPTIONS:['Bitmask of optical flow options. Bit 0 marks the flow as roll/pitch stabilised.',{0:'Stabilised flag clear',1:'Roll/pitch stabilised flag set'}],
    FLOW_FXSCALER:['Adjusts optical flow scale for the sensor’s X axis in parts per thousand.'],
    FLOW_FYSCALER:['Adjusts optical flow scale for the sensor’s Y axis in parts per thousand.'],
    FLOW_ORIENT_YAW:['Specifies the yaw alignment of the optical flow sensor relative to the airframe.'],
    VISO_TYPE:['Selects the visual odometry input backend.',{0:'None',1:'MAVLink',2:'Intel T265',3:'VOXL'}],
    PLND_ENABLED:['Enables precision-landing support.',ENABLED],
    PLND_TYPE:['Selects the input used by precision landing.'],
    LAND_ALT_LOW_M:['Height in metres at which ArduCopter switches to its lower landing speed.'],
    LAND_SPD_MS:['Final landing descent speed in metres per second.'],
    DISARM_DELAY:['Delay in seconds before automatic disarming after landing is detected.'],
    MOT_THST_HOVER:['Estimated motor throttle fraction needed to hover.'],
    BATT_CAPACITY:['Configured battery capacity, normally in milliamp-hours.']
  };
  const EKF_SOURCE = {
    POSXY:['horizontal position',{0:'None',3:'GPS',4:'Beacon',6:'ExternalNav'}],
    VELXY:['horizontal velocity',{0:'None',3:'GPS',4:'Beacon',5:'Optical flow',6:'ExternalNav',7:'Wheel encoder'}],
    POSZ:['vertical position',{0:'None',1:'Barometer',2:'Rangefinder',3:'GPS',4:'Beacon',6:'ExternalNav'}],
    VELZ:['vertical velocity',{0:'None',3:'GPS',4:'Beacon',6:'ExternalNav'}],
    YAW:['heading',{0:'None',1:'Compass',2:'GPS',3:'GPS with compass fallback',6:'ExternalNav',8:'GSF yaw estimator'}]
  };

  function field(id) {
    if (/^RCIN\.C\d+$/.test(id)) return [`RC channel ${id.split('C').at(-1)}`,
      'Input from the radio receiver, usually shown as pulse width in microseconds. The channel assignment determines its function.'];
    return fields[id.replace(/\[\d+\](?=\.)/,'')];
  }

  function parameter(log,p) {
    if (log.kind !== 'ArduPilot DataFlash') return null;
    const firmware=(log.firmware || '').toLowerCase();
    const vehicle=['plane','rover','sub','blimp'].find(type=>new RegExp(`^(?:ardu)?${type}\\b`).test(firmware)) || 'copter';
    let item=Object.hasOwn(AP_PARAMS,p.name) ? AP_PARAMS[p.name] : null;
    const source=p.name.match(/^EK3_SRC([123])_(POSXY|VELXY|POSZ|VELZ|YAW)$/);
    if (source) {
      const [axis,values]=EKF_SOURCE[source[2]];
      item=[`Selects the input EKF3 uses for ${axis} when source set ${source[1]} is active.`,values];
    }
    if (vehicle!=='copter' && p.name.startsWith('FS_')) item=null;
    const lookupValue=Number(p.value.toPrecision(6));
    const target=encodeURIComponent(p.name+':').replace(/-/g,'%2D');
    return {
      meaning:item?.[0], value:item?.[1]?.[lookupValue],
      href:`https://ardupilot.org/${vehicle}/docs/parameters.html#:~:text=${target}`,
      label:`ArduPilot ${vehicle[0].toUpperCase()+vehicle.slice(1)} reference`
    };
  }

  function fieldDocs(kind) {
    return kind==='ArduPilot DataFlash' ? 'https://ardupilot.org/copter/docs/logmessages.html' : '';
  }

  return {presets,field,parameter,fieldDocs};
})();
if (typeof module !== 'undefined') module.exports = Guidance;
