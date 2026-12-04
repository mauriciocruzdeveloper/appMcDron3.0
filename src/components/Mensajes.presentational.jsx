import TextareaAutosize from "react-textarea-autosize";
import { ComboBox } from './common';

const MensajesPresentational = (props) => {

    // Para hacer pruebas, luego desectructurar dentro de los parámetros de la función anónima.
    const { 
        admin,
        cliente,
        usuario,
        messageData,
        coleccionMensajes,
        changeInputMessage,
        handleSendMessage,
        handleOnChangeUsuarios,
        usuariosSelect,
    } = props;

    console.table("MENSAJES presentational"); 

    return (
        <div className="p-4" >

            {admin && usuariosSelect ?
            <div className="card mb-3">
                <div className="card-body">
                    <h5 className="card-title bluemcdron">CLIENTE</h5>
                    <div>
                        <label className="form-label">E-mail</label>
                        <ComboBox
                            options={usuariosSelect}
                            onChange={e => handleOnChangeUsuarios(e)}
                            id="EmailUsu"
                            value={cliente?.id || ''}
                            placeholder="Seleccionar cliente..."
                            noOptionsMessage="No se encontraron clientes"
                        />
                    </div>
                </div>
            </div>
            : null }


            <div className="d-flex flex-column-reverse">

                {coleccionMensajes.map(message => (
                    <div
                    key={message.id}
                    className="card mb-3 p-2" 
                    aria-current="true"
                    style=
                    { 
                        { 
                        backgroundColor: 
                        (message.data.senderName == usuario.data.NombreUsu) 
                            ? "#88CCEE" 
                            : "#FFFFFF",
                        color: "#1f2937"
                        }
                    }
                    >
                    <div className="w-100" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <strong className="mb-1 d-block">{message.data.senderName}</strong>
                        <p className='mb-1 text-break' style={{ whiteSpace: 'pre-wrap' }}>{message.data.content}</p>
                    </div>
                    <small>{new Date(message.data.date).toLocaleString()}</small>
                    </div>
                ))}

                <div className="card mb-3 p-2" aria-current="true">
                    <div className="d-flex w-100 justify-content-between gap-2">
                        <TextareaAutosize
                            onChange={e => changeInputMessage(e.target)} 
                            className="form-control" 
                            id="newMessage"
                            value={messageData}
                            rows="5"
                        />
                        <button 
                            type="submit" 
                            className="btn btn-outline-secondary bg-bluemcdron text-white" 
                            onClick={handleSendMessage}
                        >
                            <i className="bi bi-send"></i>
                        </button>
                    </div>
                </div>

            </div>
        </div>
    );
};

export default MensajesPresentational;