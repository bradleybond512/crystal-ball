import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFaaXml } from '../../../server/crystalball/aviation/v1/_shared.ts';

test('FAA retains a ground stop when a later delay type lists an arrival delay for the same airport', () => {
  const delays = parseFaaXml(`
    <AIRPORT_STATUS_INFORMATION>
      <Delay_type>
        <Ground_Stop_List>
          <Ground_Stop><ARPT>JFK</ARPT><Reason>Wind</Reason></Ground_Stop>
        </Ground_Stop_List>
      </Delay_type>
      <Delay_type>
        <Arrival_Departure_Delay_List>
          <Delay>
            <ARPT>JFK</ARPT><Reason>Arrival</Reason>
            <Arrival_Delay><Min>10</Min><Max>20</Max></Arrival_Delay>
          </Delay>
        </Arrival_Departure_Delay_List>
      </Delay_type>
    </AIRPORT_STATUS_INFORMATION>
  `);

  assert.deepEqual(delays, new Map([
    ['JFK', { airport: 'JFK', reason: 'Wind', avgDelay: 60, type: 'ground_stop' }],
  ]));
});

test('FAA rounds delay ranges for different airports independently within a single delay type', () => {
  const delays = parseFaaXml(`
    <AIRPORT_STATUS_INFORMATION>
      <Delay_type>
        <Arrival_Departure_Delay_List>
          <Delay>
            <ARPT>ORD</ARPT><Reason>Arrival</Reason>
            <Arrival_Delay><Min>10</Min><Max>21</Max></Arrival_Delay>
          </Delay>
          <Delay>
            <ARPT>SFO</ARPT><Reason>Departure</Reason>
            <Departure_Delay><Min>28</Min><Max>35</Max></Departure_Delay>
          </Delay>
        </Arrival_Departure_Delay_List>
      </Delay_type>
    </AIRPORT_STATUS_INFORMATION>
  `);

  assert.deepEqual(delays, new Map([
    ['ORD', { airport: 'ORD', reason: 'Arrival', avgDelay: 16, type: 'arrival_delay' }],
    ['SFO', { airport: 'SFO', reason: 'Departure', avgDelay: 32, type: 'departure_delay' }],
  ]));
});

test('FAA returns no delays when the airport status root is missing', () => {
  assert.deepEqual(parseFaaXml('<error>Unavailable</error>'), new Map());
});
